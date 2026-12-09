/*!
 * spatial-light-color-card — Home Assistant Lovelace custom card.
 * Repository: https://github.com/Mihonarium/hass-spatial-lights-card
 * License:    MIT
 */

class SpatialLightColorCard extends HTMLElement {
  // Color modes that indicate an actual RGB color choice (not pure temperature).
  static RGB_COLOR_MODES = new Set(['hs', 'rgb', 'xy', 'rgbw', 'rgbww']);
  // Tolerance (sRGB Euclidean distance) for grouping live colors and matching active presets.
  static COLOR_TOLERANCE = 30;
  // How long the plan keeps showing a released gesture's value while waiting for Home Assistant to report it.
  static PREVIEW_HOLD_MS = 4000;
  // Tolerance (Kelvin) for grouping live temperatures and matching active temp presets.
  static TEMP_TOLERANCE = 100;

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });

    /** Core state */
    this._config = {};
    this._hass = null;

    /** Selection & interactions */
    this._selectedLights = new Set();
    this._dragState = null;             // { entity, startX, startY, initialLeft, initialTop, rect, moved }
    this._selectionBox = null;          // HTMLElement for rubberband selection (created lazily on drag)
    this._selectionStart = null;        // { x, y, clientX, clientY } — armed on empty-canvas pointerdown
    this._holdLassoArmed = false;        // one-gesture override of rectangle selection
    this._selectionPointerId = null;    // pointer that armed the rubber-band
    this._selectionModeAdditive = false;
    this._selectionBase = null;
    this._selectionRaf = null;          // coalesces rubber-band hit-testing to one run/frame
    this._pendingSelectionRect = null;
    /**
     * Touch gesture arbitration for empty-canvas drags. With
     * canvas_touch_scroll the canvas is touch-action:auto and WE decide who
     * owns the gesture on the first cancelable touchmove (_handleCanvasTouchMove):
     * clearly-vertical movement is declined to the browser (native scroll,
     * we get pointercancel), anything else is claimed with preventDefault
     * and stays a marquee for the whole drag. 'select' | 'scroll' | null.
     * A ~300ms still hold (_selectionHoldTimer) claims 'select' outright,
     * for deliberately vertical box drags.
     */
    this._selectionHoldTimer = null;
    this._selectionTouchClaim = null;

    /** UI state */
    this._yamlModalOpen = false;

    /** History (positions undo/redo) */
    this._history = [];
    this._historyIndex = -1;

    /** Pending user inputs (debounced applies) */
    this._pendingBrightness = null;
    this._pendingTemperature = null;
    this._pendingColor = null;

    /**
     * Set to 'brightness' or 'temperature' while the user is mid-drag on a
     * slider. `_updateControlValues` skips writing `el.value` for the active
     * slider so HA state pushes don't fight the user's finger.
     */
    this._activeSliderGesture = null;

    /** Settings */
    this._gridSize = 25;
    this._snapOnModifier = true;  // if true, requires Alt key to snap
    this._lockPositions = true;
    /**
     * Position-editing mode. Editor-session state, NOT config: it arrives
     * via the 'spatial-card-edit-mode' window event (plus a hello handshake
     * on connect) and must never persist into the saved dashboard config —
     * a card that saved `_edit_positions: true` used to stay in reposition
     * mode forever on the live dashboard.
     */
    this._editPositionsMode = false;
    this._editorId = null;
    this._boundEditModeChange = null;
    this._iconRefreshHandle = null;
    this._iconRehydrateHandle = null;

    /** Animation frame / batching */
    this._raf = null;
    this._colorWheelActive = false;
    this._colorWheelObserver = null;
    this._canvasObserver = null;
    this._glowResizeTimer = null;   // trailing debounce for resize-driven glow updates
    this._glowResizeLast = 0;
    this._colorWheelFrame = null;
    this._colorWheelLastSize = null;
    this._colorWheelCancel = null;
    this._colorWheelGesture = null;    // { pointerId, isTouch, startScroll: {x,y}, scrolled, pendingColor }

    /**
     * Live color application throttle. Mouse drags on the mini wheel used to
     * fire a service call per pointermove (60-144/sec) — far past what Hue or
     * Zigbee can absorb. Live applies now go through a leading+trailing
     * throttle; the release commit stays immediate and unthrottled.
     */
    this._liveWheelTimer = null;
    this._liveWheelPendingRgb = null;
    /** Trailing debounce for keyboard-driven slider change commits */
    this._sliderCommitTimers = { brightness: null, temperature: null };

    /** Large color wheel (long-press) */
    this._largeColorWheelOpen = false;
    this._largeColorWheelOpenedAt = 0;
    this._colorWheelLongPressTimer = null;
    this._colorWheelLongPressStart = null;
    this._colorWheelLongPressed = false;
    this._largeWheelGesture = null;

    /** Cached DOM refs (stable after first render) */
    this._els = {
      canvas: null,
      controlsFloating: null,
      controlsBelow: null,
      powerToggle: null,
      brightnessSlider: null,
      brightnessValue: null,
      temperatureSlider: null,
      temperatureValue: null,
      colorWheel: null,
      yamlModal: null,
      yamlOutput: null,
      colorWheelOverlay: null,
      colorWheelLarge: null,
      colorWheelMagnifier: null,
      colorWheelMagnifierCanvas: null,
      colorWheelPreviewSwatch: null,
      announcer: null,
    };
    this._announceTimer = null;

    /** Global bindings */
    this._boundKeyDown = null;
    this._boundIconsetAdded = null;
    this._boundMoreInfo = null;
    this._boundVisibilityChange = null;
    this._boundWindowBlur = null;

    /** Touch affordances */
    this._longPressTimer = null;
    this._longPressTriggered = false;
    this._pendingTap = null;
    this._lastTap = null;
    /** Undo/redo for light-state changes made from this card (see _captureUndo) */
    this._lightUndoStack = [];
    this._lightRedoStack = [];
    this._openUndoStep = null;
    this._expectedChanges = new Map(); // entity_id -> { until, want }: state changes that are the card's own doing
    this._historyLastActivity = 0;
    this._historyPulsed = false;
    this._historyHintTimer = null;
    /**
     * True once a preset hold-to-preview fires; the click that the browser
     * synthesizes when the finger lifts must be swallowed, otherwise merely
     * inspecting a preset applies it (iOS fires click after stationary holds
     * of any duration). Cleared by the swallowed click or the next pointerdown.
     */
    this._suppressPresetClick = false;

    /** Overlay coordination */
    this._moreInfoOpen = false;

    /** Canvas elements (non-entity: links, sensors, templates) */
    this._templateSubscriptions = new Map();   // element id → unsubscribe fn
    this._templateResults = new Map();          // element id → rendered string
    this._pendingElementTap = null;             // { elementId, pointerId, startX, startY, pointerType }
    this._elementLongPressTimer = null;
    this._elementLongPressTriggered = false;
    this._elementTapTimeout = null;
    this._lastElementTap = null;                // { elementId, time }

    /**
     * Zigbee2MQTT group detection. Z2M auto-exposes its groups as `light.*`
     * MQTT entities whose entity-registry `capabilities.group_entities` lists
     * the member entity IDs. Addressing the group entity triggers a single
     * Zigbee groupcast — all bulbs respond simultaneously, which a flat
     * `entity_id: [array]` cannot achieve no matter how it's batched.
     */
    this._zigbeeGroups = null;            // Map<groupEntityId, Set<memberEntityId>>
    this._zigbeeGroupsLoading = false;
    this._zigbeeGroupsLoaded = false;
    this._zigbeeGroupsUnsub = null;       // entity_registry_updated unsubscribe
    this._zigbeeGroupsRefreshTimer = null;
  }


  /** Easy Floorplan interoperability. Only declarative, validated geometry
   * is imported: no source card HTML, actions, templates or custom CSS. */
  static easyFloorplanFloors(source) {
    if (!source || typeof source !== 'object' ||
        source.type !== 'custom:easy-floorplan-card') throw Error('Choose an Easy Floorplan card configuration.');
    return Array.isArray(source.floors) && source.floors.length
      ? source.floors.filter(f => f && typeof f === 'object')
      : [{...source, id:'default', name:source.title || 'Floor plan'}];
  }

  // 2D furniture geometry from Easy Floorplan, pinned at c57123fddb01369bc8eed4f50bfbf8a4f788fe28.
  // https://github.com/nicosandller/easy-floorplan/tree/c57123fddb01369bc8eed4f50bfbf8a4f788fe28/furniture
  /*
   * MIT License
   *
   * Copyright (c) 2026 Nicolas Sandller
   *
   * Permission is hereby granted, free of charge, to any person obtaining a copy
   * of this software and associated documentation files (the "Software"), to deal
   * in the Software without restriction, including without limitation the rights
   * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
   * copies of the Software, and to permit persons to whom the Software is
   * furnished to do so, subject to the following conditions:
   *
   * The above copyright notice and this permission notice shall be included in all
   * copies or substantial portions of the Software.
   *
   * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
   * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
   * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
   * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
   * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
   * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
   * SOFTWARE.
   */
  static EASY_FLOORPLAN_SYMBOLS = Object.fromEntries([
    {"id":"airHandler","parts":[{"rect":[0,0,100,100],"rx":7.142857},{"line":[8,8,92,92],"role":"detail","opacity":0.8},{"line":[8,92,92,8],"role":"detail","opacity":0.8}]},
    {"id":"awning","parts":[{"rect":[0,0,100,100],"role":"body","fillOpacity":0.18},{"repeat":5,"step":[20,0],"part":{"rect":[0,0,10,100],"role":"solid","opacity":0.18}},{"rect":[0,0,100,6],"role":"solid","opacity":0.55},{"line":[0,94,100,94],"role":"thin"}],"extend":{"axis":"h","min":0.06,"open":"extended"}},
    {"id":"bathtub","parts":[{"rect":[0,0,100,100],"rx":5.263158},{"rect":[6,12,88,76],"rx":12,"role":"line"},{"circle":[14,50,5.5],"role":"thin"}]},
    {"id":"bed","parts":[{"rect":[0,0,100,100],"rx":2.666667},{"line":[0,26,100,26],"role":"line"},{"rect":[10,6,34,14],"rx":2,"role":"thin"},{"rect":[56,6,34,14],"rx":2,"role":"thin"}]},
    {"id":"bookcase","parts":[{"rect":[0,0,100,100],"role":"body"},{"rect":[7,6,86,88],"role":"line"},{"repeat":2,"step":[0,30],"part":{"line":[7,34,93,34]}},{"repeat":3,"step":[13,0],"part":{"rect":[13,12,10,22],"role":"thin"}},{"polygon":[[61,15],[70,12],[82,31],[73,34]],"role":"thin"},{"repeat":3,"step":[13,0],"part":{"rect":[48,41,10,23],"role":"thin"}},{"rect":[14,83,34,11],"role":"thin"},{"line":[14,88,48,88],"role":"detail"},{"rect":[66,72,13,22],"role":"thin"}]},
    {"id":"bunkBed","parts":[{"rect":[2,0,3,100],"role":"body"},{"rect":[95,0,3,100],"role":"body"},{"rect":[5,14,90,7],"role":"body"},{"rect":[5,21,90,3],"role":"thin"},{"rect":[5,77,90,7],"role":"body"},{"rect":[5,84,90,3],"role":"thin"},{"rect":[5,3,74,3],"role":"thin"},{"line":[5,10,79,10],"role":"thin"},{"rect":[9,11,17,3],"role":"detail"},{"rect":[9,74,17,3],"role":"detail"},{"rect":[79,3,2,97],"role":"body"},{"rect":[91,14,2,86],"role":"body"},{"repeat":6,"step":[0,13],"part":{"line":[81,25,91,25],"role":"thin"}}]},
    {"id":"chair","parts":[{"rect":[0,0,100,100],"rx":9.090909},{"line":[0,22,100,22],"role":"line"}]},
    {"id":"cornerShelf","parts":[{"polygon":[[0,0],[100,0],[100,50],[50,100],[0,100]],"role":"body"},{"polygon":[[0,0],[6,0],[6,6],[0,6]],"role":"thin"},{"rect":[94,0,6,50],"role":"body"},{"rect":[0,94,50,6],"role":"body"},{"polygon":[[6,29],[29,6],[33,6],[6,33]],"role":"thin"},{"polygon":[[6,55],[55,6],[59,6],[6,59]],"role":"thin"},{"polygon":[[6,81],[81,6],[85,6],[6,85]],"role":"thin"},{"polygon":[[19,94],[94,19],[94,23],[23,94]],"role":"thin"},{"polygon":[[45,94],[94,45],[94,49],[49,94]],"role":"thin"}]},
    {"id":"cornerShowerCurved","parts":[{"path":[["M",100,0],["L",100,100],["L",94,100],["C",47,105,-5,53,0,6],["L",0,0],["Z"]],"role":"body"},{"path":[["M",6,8],["C",6,30,15,51,30,66]],"role":"thin"},{"path":[["M",34,70],["C",50,85,71,94,92,94]],"role":"thin"},{"rect":[2,2,8,7],"role":"body"},{"rect":[91,90,7,8],"role":"body"},{"path":[["M",26.301,61.587],["Q",27.29,60.743,28.939,60.52],["Q",28.27,59.119,26.993,58.237],["Q",26.511,59.83,25.522,60.674],["Z"]],"role":"solid"},{"path":[["M",25.844,61.976],["Q",24.855,62.82,24.373,64.413],["Q",23.096,63.531,22.427,62.13],["Q",24.076,61.907,25.065,61.063],["Z"]],"role":"solid"},{"path":[["M",39.6,74.462],["Q",40.42,73.453,42.001,72.934],["Q",41.089,71.678,39.672,71.043],["Q",39.488,72.697,38.668,73.706],["Z"]],"role":"solid"},{"path":[["M",39.222,74.928],["Q",38.402,75.937,38.218,77.591],["Q",36.801,76.956,35.889,75.7],["Q",37.47,75.181,38.29,74.172],["Z"]],"role":"solid"},{"rect":[69,20,12,12],"rx":1,"role":"detail"},{"repeat":3,"step":[3,0],"part":{"line":[72,23,72,29],"role":"hint"}}]},
    {"id":"curtain","parts":[{"rect":[0,0,100,100],"role":"body","fillOpacity":0.1,"opacity":0.5},{"path":[["M",0,50],["Q",6.25,0,12.5,50],["Q",18.75,100,25,50],["Q",31.25,0,37.5,50],["Q",43.75,100,50,50],["Q",56.25,0,62.5,50],["Q",68.75,100,75,50],["Q",81.25,0,87.5,50],["Q",93.75,100,100,50]],"role":"line"},{"line":[0,0,0,100],"role":"line","width":3}],"extend":{"axis":"w","min":0.14,"open":"retracted"}},
    {"id":"desk","parts":[{"rect":[0,0,100,100],"rx":6.666667},{"line":[0,55,100,55],"role":"detail"}]},
    {"id":"dishwasher","parts":[{"rect":[0,0,100,100],"rx":6.666667},{"rect":[10,24,80,62],"rx":5,"role":"detail","opacity":0.8},{"line":[6,88,94,88],"role":"line"}]},
    {"id":"dresser","parts":[{"rect":[0,0,100,100],"role":"body"},{"line":[0,8,100,8],"role":"thin"},{"line":[50,8,50,93],"role":"thin"},{"repeat":3,"step":[0,28],"part":{"rect":[2,11,46,24],"role":"thin"}},{"repeat":3,"step":[0,28],"part":{"rect":[52,11,46,24],"role":"thin"}},{"line":[2,94,98,94],"role":"detail"}]},
    {"id":"dryer","parts":[{"rect":[0,0,100,100],"rx":6.666667},{"line":[6,18,94,18],"role":"detail"},{"circle":[50,56,30],"role":"line"},{"circle":[50,56,13.5],"role":"detail"}]},
    {"id":"fishTank","parts":[{"rect":[0,0,100,100],"rx":10},{"rect":[5,12,90,76],"role":"hint"},{"ellipse":[32,40,7,9],"role":"thin"},{"path":[["M",39,40],["L",44,32],["L",44,48],["Z"]],"role":"solid"},{"ellipse":[68,60,7,9],"role":"thin"},{"path":[["M",61,60],["L",56,52],["L",56,68],["Z"]],"role":"solid"},{"circle":[82,32,4],"role":"hint"}]},
    {"id":"fridge","parts":[{"rect":[0,0,100,100],"rx":6.666667},{"line":[0,40,100,40],"role":"line"},{"line":[84,12,84,30],"role":"line"},{"line":[84,50,84,84],"role":"line"}]},
    {"id":"hotTub","parts":[{"rect":[0,0,100,100],"rx":3.333333},{"circle":[50,50,36],"role":"line"},{"circle":[27.68,27.68,5],"role":"hint","space":"square"},{"circle":[72.32,27.68,5],"role":"hint","space":"square"},{"circle":[27.68,72.32,5],"role":"hint","space":"square"},{"circle":[72.32,72.32,5],"role":"hint","space":"square"}]},
    {"id":"indoorPalm","parts":[{"circle":[50,57,21],"role":"body"},{"circle":[50,57,17],"role":"detail"},{"path":[["M",50,57],["Q",32,62,24,43]],"role":"detail"},{"path":[["M",50,57],["Q",47,34,65,27]],"role":"detail"},{"path":[["M",50,57],["Q",56,60,62,70]],"role":"detail"},{"path":[["M",24,43],["Q",33.75,48.02,43.97,44.05],["Q",33.88,45.52,24,43],["Z"]],"role":"body","width":0.8,"fillOpacity":0.18},{"path":[["M",24,43],["Q",29.74,49.29,34.7,56.21],["Q",31.68,47.72,24,43],["Z"]],"role":"body","width":0.8,"fillOpacity":0.18},{"path":[["M",24,43],["Q",13.37,50.83,12.36,63.99],["Q",15.56,52.04,24,43],["Z"]],"role":"body","width":0.8,"fillOpacity":0.18},{"path":[["M",24,43],["Q",13.79,41.56,4.11,45.09],["Q",14.05,44.05,24,43],["Z"]],"role":"body","width":0.8,"fillOpacity":0.18},{"path":[["M",24,43],["Q",16.96,37.19,12.19,29.42],["Q",15.08,38.83,24,43],["Z"]],"role":"body","width":0.8,"fillOpacity":0.18},{"path":[["M",24,43],["Q",31.05,33.27,31.49,21.25],["Q",28.69,32.45,24,43],["Z"]],"role":"body","width":0.8,"fillOpacity":0.18},{"path":[["M",65,27],["Q",77.76,34.31,92.39,32.82],["Q",78.28,31.87,65,27],["Z"]],"role":"body","width":0.8,"fillOpacity":0.18},{"path":[["M",65,27],["Q",71.35,36.6,76.85,46.71],["Q",73.49,35.31,65,27],["Z"]],"role":"body","width":0.8,"fillOpacity":0.18},{"path":[["M",65,27],["Q",56.46,33.9,58.19,44.74],["Q",58.79,34.79,65,27],["Z"]],"role":"body","width":0.8,"fillOpacity":0.18},{"path":[["M",65,27],["Q",52.27,27.6,40.74,33.05],["Q",52.87,30.02,65,27],["Z"]],"role":"body","width":0.8,"fillOpacity":0.18},{"path":[["M",65,27],["Q",56.59,22.33,50.03,15.3],["Q",55.05,24.3,65,27],["Z"]],"role":"body","width":0.8,"fillOpacity":0.18},{"path":[["M",65,27],["Q",67.07,15.16,62.2,4.17],["Q",64.59,15.46,65,27],["Z"]],"role":"body","width":0.8,"fillOpacity":0.18},{"path":[["M",65,27],["Q",76.92,21.13,82.37,9.02],["Q",75.12,19.4,65,27],["Z"]],"role":"body","width":0.8,"fillOpacity":0.18},{"path":[["M",62,70],["Q",72.65,76.24,84.72,73.6],["Q",73.05,73.77,62,70],["Z"]],"role":"body","width":0.8,"fillOpacity":0.18},{"path":[["M",62,70],["Q",66.58,80.01,70.24,90.4],["Q",68.9,79.08,62,70],["Z"]],"role":"body","width":0.8,"fillOpacity":0.18},{"path":[["M",62,70],["Q",51.6,71.75,48.42,81.81],["Q",53.24,73.64,62,70],["Z"]],"role":"body","width":0.8,"fillOpacity":0.18},{"path":[["M",62,70],["Q",56.01,64.14,47.74,62.74],["Q",54.87,66.37,62,70],["Z"]],"role":"body","width":0.8,"fillOpacity":0.18},{"path":[["M",62,70],["Q",62.61,59.91,66.16,50.44],["Q",60.17,59.39,62,70],["Z"]],"role":"body","width":0.8,"fillOpacity":0.18}]},
    {"id":"ladderShelf","parts":[{"line":[10,8,90,92],"role":"detail"},{"line":[90,8,10,92],"role":"detail"},{"rect":[3,0,7,100],"role":"body"},{"rect":[90,0,7,100],"role":"body"},{"repeat":3,"step":[0,36],"part":{"rect":[10,16,80,5],"role":"body"}}]},
    {"id":"piano","parts":[{"rect":[0,0,100,100],"rx":6.666667},{"line":[4,70,96,70],"role":"thin"},{"repeat":7,"step":[12.5,0],"part":{"line":[12.5,70,12.5,94],"role":"hint"}},{"line":[4,22,96,22],"role":"hint","opacity":0.5}]},
    {"id":"plant","parts":[{"ellipse":[50,50,50,50],"role":"body"},{"circle":[50,38,18],"role":"thin"},{"circle":[34,58,18],"role":"thin"},{"circle":[66,58,18],"role":"thin"}]},
    {"id":"quarterTub","parts":[{"path":[["M",100,0],["L",100,96],["Q",100,100,96,100],["C",43,98,2,57,0,4],["Q",0,0,4,0],["Z"]],"role":"body"},{"path":[["M",17,7],["L",76,7],["Q",90,8,93,24],["L",93,83],["Q",93,93,83,92],["C",44,87,13,56,8,17],["Q",7,7,17,7],["Z"]],"role":"line"},{"path":[["M",62,8],["Q",61,24,69,31],["Q",76,39,92,38]],"role":"detail"},{"path":[["M",32,28],["C",47,20,75,45,77,65],["C",76,78,58,76,42,60],["C",26,44,23,33,32,28]],"role":"detail"},{"circle":[36,15,2],"role":"hint"},{"circle":[51,16,2],"role":"hint"},{"circle":[84,49,2],"role":"hint"},{"circle":[85,64,2],"role":"hint"},{"circle":[23,42,2],"role":"hint"},{"circle":[32,57,2],"role":"hint"},{"circle":[43,68,2],"role":"hint"},{"circle":[58,77,2],"role":"hint"},{"circle":[70,40,2],"role":"hint"},{"circle":[76,47,3],"role":"detail"},{"circle":[76,47,1.2],"role":"hint"},{"polyline":[[96,26],[89,26],[89,30]],"role":"thin"},{"circle":[97,36,1.5],"role":"solid"},{"circle":[97,42,1.5],"role":"solid"},{"path":[["M",27.759,67.291],["L",32.709,72.241],["Q",33.063,72.594,33.416,72.241],["L",33.841,71.816],["Q",34.194,71.463,33.841,71.109],["L",28.891,66.159],["Q",28.537,65.806,28.184,66.159],["L",27.759,66.584],["Q",27.406,66.937,27.759,67.291],["Z"]],"role":"thin"},{"line":[29.386,67.786,32.214,70.614],"role":"hint"}]},
    {"id":"roundTable","parts":[{"ellipse":[50,50,50,50],"role":"body"}]},
    {"id":"rug","parts":[{"rect":[0,0,100,100],"rx":12,"role":"body","fillOpacity":0.08,"dash":[8,5]},{"rect":[10,10,80,80],"rx":8,"role":"detail","opacity":0.6}]},
    {"id":"sectional","parts":[{"polygon":[[0,0],[100,0],[100,100],[58,100],[58,55],[0,55]],"role":"body"},{"line":[0,16,100,16],"role":"line"},{"line":[9,16,9,55],"role":"line"},{"line":[58,16,58,100],"role":"line"}]},
    {"id":"sink","parts":[{"rect":[0,0,100,100],"rx":8.333333},{"rect":[12,18,76,50],"rx":8.333333,"role":"line"},{"circle":[50,10,5],"role":"line"}]},
    {"id":"sofa","parts":[{"rect":[0,0,100,100],"rx":5.555556},{"line":[0,30,100,30],"role":"line"},{"line":[12,30,12,100],"role":"line"},{"line":[88,30,88,100],"role":"line"}]},
    {"id":"stairs","parts":[{"rect":[0,0,100,100],"rx":4.444444},{"repeat":6,"step":[0,14.285714],"part":{"line":[0,14.285714,100,14.285714],"role":"thin"}},{"line":[50,96.470588,50,3.529412],"role":"thin"},{"path":[["M",38,16],["L",50,2.352941],["L",62,16]],"role":"thin"}]},
    {"id":"stove","parts":[{"rect":[0,0,100,100],"rx":6.25},{"circle":[28,28,16],"role":"line"},{"circle":[72,28,16],"role":"line"},{"circle":[28,72,16],"role":"line"},{"circle":[72,72,16],"role":"line"}]},
    {"id":"table","parts":[{"rect":[0,0,100,100],"rx":5}]},
    {"id":"tallDresser","parts":[{"rect":[0,0,100,100],"role":"body"},{"line":[0,6,100,6],"role":"thin"},{"rect":[3,10,46,13],"role":"thin"},{"rect":[51,10,46,13],"role":"thin"},{"repeat":4,"step":[0,17],"part":{"rect":[3,27,94,13],"role":"thin"}},{"line":[3,95,97,95],"role":"detail"}]},
    {"id":"toilet","parts":[{"rect":[0,0,100,100],"rx":8.333333},{"rect":[10,0,80,22],"rx":6.25,"role":"line"},{"ellipse":[50,68,34,30],"role":"line"}]},
    {"id":"tv","parts":[{"rect":[0,0,100,100],"rx":22.222222},{"line":[32,100,68,200],"role":"line"}]},
    {"id":"vanity","parts":[{"rect":[0,0,100,100],"rx":7.272727},{"ellipse":[50,56,20,26],"role":"line"},{"circle":[50,14,5],"role":"thin"}]},
    {"id":"wardrobe","parts":[{"rect":[0,0,100,100],"rx":7.272727},{"line":[50,0,50,100],"role":"line"},{"line":[44,40,44,60],"role":"line"},{"line":[56,40,56,60],"role":"line"}]},
    {"id":"washer","parts":[{"rect":[0,0,100,100],"rx":6.666667},{"line":[6,18,94,18],"role":"detail"},{"circle":[50,56,30],"role":"line"},{"circle":[16,9,4.5],"role":"thin"}]},
    {"id":"waterHeater","parts":[{"ellipse":[50,50,50,50],"role":"body"},{"circle":[50,50,17],"role":"thin"}]}
  ].map(d=>[d.id,d]));


  // The import format contains only declarative numeric geometry. Neither SVG
  // markup nor CSS is copied from an untrusted symbol.
  static normalizeFurnitureSymbol(raw,fallbackId) {
    if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
    const validId=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(id);
    const id=validId(raw.id)?raw.id:validId(fallbackId)?fallbackId:null;
    if(!id||!Array.isArray(raw.parts)||!raw.parts.length||raw.parts.length>256)return null;
    const n=v=>typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=1000000;
    const tuple=(v,len)=>Array.isArray(v)&&v.length===len&&v.every(n);
    const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
    const vb=tuple(raw.viewBox,4)&&raw.viewBox[2]>0&&raw.viewBox[3]>0?raw.viewBox:[0,0,100,100];
    const roles=['body','line','thin','detail','hint','solid'];
    const normalPart=p=>{
      if(!p||typeof p!=='object'||Array.isArray(p))return null;
      const out={};
      const k=['rect','line','circle','ellipse','polygon','polyline','path'].find(k=>Object.hasOwn(p,k));
      if(!k)return null;
      const a=p[k];
      if(k==='polygon'||k==='polyline'){
        if(!Array.isArray(a)||a.length<2||a.length>256||!a.every(v=>tuple(v,2)))return null;
      }else if(k==='path'){
        const arity={M:2,L:2,Q:4,C:6,Z:0};
        if(!Array.isArray(a)||!a.length||a.length>256||String(a[0]?.[0]).toUpperCase()!=='M'||!a.every(cmd=>Array.isArray(cmd)&&typeof cmd[0]==='string'&&Object.hasOwn(arity,cmd[0].toUpperCase())&&cmd.length===1+arity[cmd[0].toUpperCase()]&&cmd.slice(1).every(n)))return null;
      }else if(!tuple(a,k==='circle'?3:4))return null;
      if((k==='rect'||k==='ellipse')&&(a[2]<0||a[3]<0)||k==='circle'&&a[2]<0)return null;
      out[k]=k==='path'?a.map(cmd=>[cmd[0].toUpperCase(),...cmd.slice(1)]):JSON.parse(JSON.stringify(a));
      if(roles.includes(p.role))out.role=p.role;
      if(p.space==='square')out.space='square';
      if(n(p.rx))out.rx=clamp(p.rx,0,1000000);
      if(n(p.width))out.width=clamp(p.width,0,8);
      if(n(p.opacity))out.opacity=clamp(p.opacity,0,1);
      if(n(p.fillOpacity))out.fillOpacity=clamp(p.fillOpacity,0,1);
      if(Array.isArray(p.dash)&&p.dash.length&&p.dash.length<=8&&p.dash.every(n))out.dash=p.dash.map(v=>clamp(v,0,100));
      return out;
    };
    const parts=[];let count=0;
    for(const p of raw.parts){
      if(p&&Object.hasOwn(p,'repeat')){
        if(!Number.isInteger(p.repeat)||p.repeat<1||p.repeat>64||!tuple(p.step,2))return null;
        const part=normalPart(p.part);
        if(!part)return null;
        parts.push({repeat:p.repeat,step:[...p.step],part});
        count+=p.repeat;
      }else{
        const part=normalPart(p);
        if(!part)return null;
        parts.push(part);count++;
      }
      if(count>256)return null;
    }
    return {id,viewBox:[...vb],parts};
  }

  static normalizeImportedFurnitureSymbols(raw) {
    const out=Object.create(null);
    if(!raw||typeof raw!=='object'||Array.isArray(raw))return out;
    for(const [key,value] of Object.entries(raw).slice(0,300)){
      const def=this.normalizeFurnitureSymbol(value,key);
      if(def)out[def.id]=def;
    }
    return out;
  }

  static renderImportedFurnitureSymbol(def,w,h,color) {
    if(!def)return '';
    const [vx,vy,vw,vh]=def.viewBox||[0,0,100,100];
    const roles={body:[2,1,.12],line:[2,1,0],thin:[1.5,1,0],detail:[1.5,.7,0],hint:[1,.6,0],solid:[0,.7,1]};
    let html='';
    for(const raw of def.parts){
      const p=raw.part||raw;
      const k=['rect','line','circle','ellipse','polygon','polyline','path'].find(k=>Object.hasOwn(p,k));
      if(!k)continue;
      const bw=p.space==='square'?Math.min(w,h):w,bh=p.space==='square'?Math.min(w,h):h;
      const kx=bw/vw,ky=bh/vh,kl=Math.min(kx,ky);
      const role=Object.hasOwn(roles,p.role)?p.role:((k==='rect'||k==='polygon')?'body':'line');
      const [sw,op,fill]=roles[role];
      const fillOpacity=p.fillOpacity??fill;
      const attrs=' stroke="'+(role==='solid'?'none':color)+'" stroke-width="'+(p.width??sw)+'" opacity="'+(p.opacity??op)+'"'+(p.dash?' stroke-dasharray="'+p.dash.join(' ')+'"':'')+' stroke-linejoin="round" fill="'+(fillOpacity>0&&k!=='line'&&k!=='polyline'?color:'none')+'" fill-opacity="'+fillOpacity+'"';
      for(let i=0;i<(raw.repeat||1);i++){
        const dx=i*(raw.step?.[0]||0),dy=i*(raw.step?.[1]||0);
        const x=v=>(v+dx-vx)*kx-bw/2,y=v=>(v+dy-vy)*ky-bh/2;
        const a=p[k];
        if(k==='rect')html+='<rect x="'+x(a[0])+'" y="'+y(a[1])+'" width="'+a[2]*kx+'" height="'+a[3]*ky+'" rx="'+(p.rx||0)*kl+'"'+attrs+'/>';
        else if(k==='line')html+='<line x1="'+x(a[0])+'" y1="'+y(a[1])+'" x2="'+x(a[2])+'" y2="'+y(a[3])+'"'+attrs+'/>';
        else if(k==='circle')html+='<circle cx="'+x(a[0])+'" cy="'+y(a[1])+'" r="'+a[2]*kl+'"'+attrs+'/>';
        else if(k==='ellipse')html+='<ellipse cx="'+x(a[0])+'" cy="'+y(a[1])+'" rx="'+a[2]*kx+'" ry="'+a[3]*ky+'"'+attrs+'/>';
        else if(k==='polygon'||k==='polyline')html+='<'+k+' points="'+a.map(v=>x(v[0])+','+y(v[1])).join(' ')+'"'+attrs+'/>';
        else if(k==='path')html+='<path d="'+a.map(cmd=>cmd[0]+(cmd.length>1?' '+cmd.slice(1).map((v,j)=>j%2?y(v):x(v)).join(' '):'')).join(' ')+'"'+attrs+'/>';
      }
    }
    return html;
  }

  static normalizeImportedPlan(source) {
    if (!source || typeof source !== 'object') return null;
    const num = (v, fallback, min=-1000000, max=1000000) =>
      typeof v === 'number' && Number.isFinite(v) ? Math.min(max,Math.max(min,v)) : fallback;
    const str = (v, fallback='') => typeof v === 'string' ? v.slice(0,500) : fallback;
    const list = v => Array.isArray(v) ? v.slice(0,3000).filter(x=>x && typeof x==='object') : [];
    const color = v => typeof v === 'string' && /^(#[0-9a-f]{3,8}|[a-z]{1,24}|(?:rgb|rgba|hsl|hsla)\([\d\s.,%+-]+\))$/i.test(v) ? v : undefined;
    const point = p => {
      const x = num(p?.x,NaN), y = num(p?.y ?? p?.true,NaN);
      return Number.isFinite(x) && Number.isFinite(y) ? {x,y} : null;
    };
    const width = num(source.width,1000,1,100000), height = num(source.height,600,1,100000);
    const rotation = [0,90,180,270].includes(source.rotation) ? source.rotation : 0;
    const palette = new Map(list(source.palette).map(p=>[str(p.name).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,''),color(p.color)]));
    const paint = v => color(v) || (typeof v==='string' ? palette.get(v.match(/^var\(--fp-color-([a-z0-9-]+)\)$/)?.[1]) : undefined);
    const image = v => typeof v==='string' && ((v.length<=4000 && /^(\/(?!\/)|https?:\/\/)/i.test(v) &&
      !/[\x00-\x20<>"'\\]/.test(v)) || (v.length<=2800000 && /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/i.test(v))) ? v : undefined;
    const wall = w => {
      const a=point({x:w.x1,y:w.y1}), b=point({x:w.x2,y:w.y2});
      if (!a || !b || Math.hypot(a.x-b.x,a.y-b.y)<.001) return null;
      return {x1:a.x,y1:a.y,x2:b.x,y2:b.y,thickness:num(w.thickness,undefined,.5,1000),divider:w.divider===true,kind:w.kind==='railing'?'railing':'wall'};
    };
    const walls=list(source.walls).map(wall).filter(Boolean);
    const areas=list(source.areas).flatMap(a=>{
      const points=list(a.points).map(point).filter(Boolean);
      if (points.length<3 || points.length!==list(a.points).length) return [];
      // Materialize room side walls for rectangular areas. Do not guess
      // where side overrides on irregular polygons belong.
      if (a.sideWalls && points.length===4) {
        const xs=[...new Set(points.map(p=>p.x))].sort((a,b)=>a-b),ys=[...new Set(points.map(p=>p.y))].sort((a,b)=>a-b);
        if(xs.length===2 && ys.length===2 && new Set(points.map(p=>p.x+','+p.y)).size===4) {
          const [l,r]=xs,[t,b]=ys;
          for(const [side,edge] of Object.entries({top:[l,t,r,t],bottom:[l,b,r,b],left:[l,t,l,b],right:[r,t,r,b]})) {
            const v=a.sideWalls[side];
            const segments=Array.isArray(v)?list(v):[{start:0,end:1,state:v}];
            for(const seg of segments) {
              if (!['wall','divider'].includes(seg.state)) continue;
              const start=num(seg.start,0,0,1),end=num(seg.end,1,0,1);
              if(end<=start)continue;
              const [x1,y1,x2,y2]=edge;
              walls.push({x1:x1+(x2-x1)*start,y1:y1+(y2-y1)*start,x2:x1+(x2-x1)*end,y2:y1+(y2-y1)*end,divider:seg.state==='divider',kind:'wall'});
            }
          }
        }
      }
      return [{points,name:str(a.name),showName:a.showName!==false,labelSize:num(a.labelSize,16,3,150),
        color:paint(a.color),opacity:num(a.opacity,.10,0,1),borderColor:paint(a.borderColor),borderWidth:num(a.borderWidth,1,0,30)}];
    });
    const openings=list(source.openings).flatMap(o=>{
      const p=point(o),length=num(o.length,0,0,100000);
      if(!p || !length || !['door','window','passage','skylight'].includes(o.type)) return [];
      return [{...p,length,angle:num(o.angle,0,-360,360),type:o.type,motion:str(o.motion,'swing'),
        flipH:o.flipH===true,flipV:o.flipV===true,invert:o.invert===true,open:o.type==='passage'||(o.type==='door'&&!o.entity&&(!o.motion||o.motion==='swing')&&o.invert!==true),
        entity:typeof o.entity==='string'&&/^[a-z_]+\.[a-z0-9_]+$/.test(o.entity)?o.entity:undefined}];
    });
    const furniture=list(source.furniture).flatMap(f=>{
      const p=point(f),w=num(f.w,0,0,100000),h=num(f.h,0,0,100000);
      if(!p||!w||!h)return [];
      return [{...p,w,h,type:str(f.type),angle:num(f.angle,0,-360,360),hand:f.hand==='left'?'left':undefined,color:paint(f.color)}];
    });
    const texts=list(source.texts).flatMap(t=>{
      const p=point(t);return p&&typeof t.text==='string'?[{...p,text:str(t.text),size:num(t.size,16,3,150),angle:num(t.angle,0,-360,360),color:paint(t.color)}]:[];
    });
    const items=list(source.items).flatMap(i=>{
      const p=point(i);
      return p&&typeof i.entity==='string'&&/^(light|switch|scene|input_boolean|binary_sensor|sensor)\.[a-z0-9_]+$/.test(i.entity)
        ?[{...p,entity:i.entity,name:str(i.name),size:num(i.size,undefined,12,160),glow:i.glow===true,
          icon:typeof i.icon==='string'&&/^mdi:[a-z0-9-]+$/.test(i.icon)?i.icon:undefined,showIcon:i.showIcon!==false}]:[];
    });
    return {width,height,rotation,skin:['odnetnin','pastel','tron'].includes(source.skin)?source.skin:'default',
      appearance:source.appearance==='line-art'?'line-art':'normal',image:image(source.image),imageFit:['stretch','cover','contain'].includes(source.imageFit)?source.imageFit:'stretch',
      imageOpacity:num(source.imageOpacity,1,0,1),walls: walls.slice(0,6000),areas,openings,furniture,texts,items,symbols:this.normalizeImportedFurnitureSymbols(source.symbols)};
  }



  static areaSetupLayout(hass,ids) {
    const registry=hass?.entities||{},devices=hass?.devices||{},areas=hass?.areas||{};
    const groups=new Map();
    for(const id of [...new Set(ids)]){
      if(!/^light\.[a-z0-9_]+$/.test(id))continue;
      const entry=registry[id],area=entry?.area_id||devices[entry?.device_id]?.area_id||'__unassigned__';
      if(!groups.has(area))groups.set(area,[]);
      groups.get(area).push(id);
    }
    const entries=[...groups.entries()].sort((a,b)=>String(areas[a[0]]?.name||a[0]).localeCompare(String(areas[b[0]]?.name||b[0])));
    const width=1000,columns=Math.max(1,Math.ceil(Math.sqrt(entries.length*1.5))),rows=Math.max(1,Math.ceil(entries.length/columns)),height=Math.max(450,rows*280);
    const tileW=width/columns,tileH=height/rows,positions={},zones=[];
    entries.forEach(([id,members],i)=>{
      const x=i%columns*tileW,y=Math.floor(i/columns)*tileH,pad=15;
      zones.push({name:areas[id]?.name||(id==='__unassigned__'?'Unassigned':id),points:[{x:x+pad,y:y+pad},{x:x+tileW-pad,y:y+pad},{x:x+tileW-pad,y:y+tileH-pad},{x:x+pad,y:y+tileH-pad}],showName:true,labelSize:16,opacity:.09,borderWidth:1,borderColor:'#999999'});
      const nc=Math.max(1,Math.ceil(Math.sqrt(members.length*tileW/tileH))),nr=Math.max(1,Math.ceil(members.length/nc));
      members.forEach((m,j)=>{positions[m]={x:100*(x+pad+(tileW-2*pad)*(j%nc+1)/(nc+1))/width,y:100*(y+pad+(tileH-2*pad)*(Math.floor(j/nc)+1)/(nr+1))/height};});
    });
    return {entities:Object.keys(positions),positions,aspect_ratio:width+':'+height,floorplan_geometry:{width,height,areas:zones},tap_room_to_select:true};
  }

  static geometryEditorDraft(config) {
    let plan=SpatialLightColorCard.normalizeImportedPlan(config.floorplan_geometry);
    const proto=SpatialLightColorCard.prototype;
    if(!plan){
      const ratio=proto._normalizeAspectRatio(config.aspect_ratio);
      const width=1000,height=ratio?width*ratio.h/ratio.w:Math.max(100,2*(Number(config.canvas_height)||450));
      const bg=proto._normalizeBackgroundImage(config.background_image);
      plan=SpatialLightColorCard.normalizeImportedPlan({width,height,image:bg?.url,
        imageFit:bg?.size==='contain'?'contain':bg?.size==='cover'?'cover':'stretch',imageOpacity:bg?.opacity});
    }
    const frame=SpatialLightColorCard.importedPlanFrame(plan);
    const fromPercent=(x,y)=>{
      const a=x*frame.W/100,b=y*frame.H/100;
      if(plan.rotation===90)return {x:b,y:plan.height-a};
      if(plan.rotation===180)return {x:plan.width-a,y:plan.height-b};
      if(plan.rotation===270)return {x:plan.width-b,y:a};
      return {x:a,y:b};
    };
    // Existing standalone shadow walls are editable geometry too.
    const key=w=>[w.x1,w.y1,w.x2,w.y2].map(v=>Math.round(v*1e5)).join(',');
    const derived=new Set(SpatialLightColorCard.planShadowWalls(plan).map(key));
    for(const w of proto._normalizeGlowWalls(config.glow_walls)){
      if(derived.has(key(w)))continue;
      const a=fromPercent(w.x1,w.y1),b=fromPercent(w.x2,w.y2);
      if(Math.hypot(a.x-b.x,a.y-b.y)>.001)plan.walls.push({x1:a.x,y1:a.y,x2:b.x,y2:b.y,kind:'wall'});
    }
    const ids=(config.entities||[]).filter(id=>typeof id==='string'&&/^[a-z_]+\.[a-z0-9_]+$/.test(id));
    const cols=Math.max(1,Math.ceil(Math.sqrt(ids.length*1.5))),rows=Math.max(1,Math.ceil(ids.length/cols));
    const lights=ids.map((id,i)=>{
      const p=config.positions?.[id],x=Number(p?.x),y=Number(p?.y);
      const placed=p?.x!=null&&p?.y!=null&&Number.isFinite(x)&&Number.isFinite(y);
      return {id,...fromPercent(placed?x:100*(i%cols+1)/(cols+1),placed?y:100*(Math.floor(i/cols)+1)/(rows+1)),...(!placed?{placementPending:true}:{})};
    });
    return {plan,lights};
  }

  // Placement progress belongs to the transactional editor draft, not YAML.
  static geometryPlacementQueue(draft) {
    return draft.lights.filter(l=>l.id.startsWith('light.')&&l.placementPending).map(l=>l.id);
  }

  static placeGeometryLight(draft,id,p) {
    const light=draft.lights.find(l=>l.id===id&&l.id.startsWith('light.'));
    if(!light||!Number.isFinite(p?.x)||!Number.isFinite(p?.y))return false;
    light.x=Math.max(0,Math.min(draft.plan.width,p.x));
    light.y=Math.max(0,Math.min(draft.plan.height,p.y));
    delete light.placementPending;
    return true;
  }

  // Do not turn on unsupported lights as a fallback, or flash a known group.
  static geometryIdentifyService(hass,id) {
    if(typeof id!=='string'||!/^light\.[a-z0-9_]+$/.test(id))return null;
    const st=hass?.states?.[id],a=st?.attributes||{};
    if(!['on','off'].includes(st?.state)||!(Number(a.supported_features)&8)||
       Array.isArray(a.entity_id)||a.is_hue_group||hass?.entities?.[id]?.platform==='group')return null;
    // Request the original power state with a native short flash. Integrations
    // differ in their flash behavior; never simulate with a delayed restore.
    return st.state==='on'?'turn_on':'turn_off';
  }

  static async identifyGeometryLight(hass,id) {
    const service=this.geometryIdentifyService(hass,id);
    if(!service||typeof hass?.callService!=='function')return false;
    await hass.callService('light',service,{entity_id:id,flash:'short'});
    return true;
  }

  static geometryEditorConfig(draft,base) {
    const p=SpatialLightColorCard.normalizeImportedPlan(draft.plan);
    if(!p)throw Error('Invalid floor geometry');
    const frame=SpatialLightColorCard.importedPlanFrame(p),positions={},entities=[];
    for(const l of draft.lights){
      if(typeof l.id!=='string'||!/^[a-z_]+\.[a-z0-9_]+$/.test(l.id)||!Number.isFinite(l.x)||!Number.isFinite(l.y)||Object.hasOwn(positions,l.id))continue;
      entities.push(l.id);positions[l.id]=frame.percent(l.x,l.y);
    }
    // The native entity list/positions, not the imported item's former
    // coordinates, are authoritative for a detached geometry.
    p.items=[];
    const result={...base,entities,positions,aspect_ratio:frame.W+':'+frame.H,floorplan_geometry:p,
      glow_walls:SpatialLightColorCard.planShadowWalls(p)};
    if(p.openings.some(o=>o.type==='door'&&o.entity)&&base.dynamic_doors!==false)result.dynamic_doors=true;
    if((base.entities||[]).includes(result.default_entity)&&!entities.includes(result.default_entity))delete result.default_entity;
    delete result.easy_floorplan;delete result.easy_floorplan_floor;
    return result;
  }


  static checkGeometryDraft(draft,tolerance=8) {
    const p=draft.plan,walls=p.walls||[],issues=[],duplicates=new Set();
    const pt=(w,n)=>({x:w['x'+n],y:w['y'+n]});
    const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
    for(let i=0;i<walls.length;i++){
      const w=walls[i],a=pt(w,1),b=pt(w,2);
      if(dist(a,b)<.01){issues.push({kind:'zero',i,label:'Wall '+(i+1)+' has no length',fix:true});duplicates.add(i);continue;}
      for(let j=0;j<i;j++){
        if(duplicates.has(j))continue;
        const v=walls[j],c=pt(v,1),d=pt(v,2);
        if((dist(a,c)<.01&&dist(b,d)<.01||dist(a,d)<.01&&dist(b,c)<.01)&&!!w.divider===!!v.divider&&(w.kind||'wall')===(v.kind||'wall')){
          issues.push({kind:'duplicate',i,j,label:'Wall '+(i+1)+' duplicates wall '+(j+1),fix:true});duplicates.add(i);break;
        }
      }
    }
    for(let i=0;i<walls.length;i++){
      if(duplicates.has(i))continue;
      for(const end of [1,2]){
        const a=pt(walls[i],end);let nearest=null;
        for(let j=0;j<walls.length;j++){
          if(j===i||duplicates.has(j))continue;
          for(const k of [1,2]){
            const d=dist(a,pt(walls[j],k));
            if(d<=.01){nearest={d:0};break;}
            if(d<=tolerance&&(!nearest||d<nearest.d))nearest={j,k,d};
          }
          if(nearest?.d===0)break;
        }
        if(nearest?.d>0&&i<nearest.j)issues.push({kind:'gap',i,end,j:nearest.j,k:nearest.k,label:'Small gap between walls '+(i+1)+' and '+(nearest.j+1),fix:true});
      }
    }
    (p.openings||[]).forEach((o,i)=>{
      if(o.type!=='skylight'&&!this.nearestGeometryWall(p,o.x,o.y,tolerance))
        issues.push({kind:'opening',i,label:'Opening '+(i+1)+' is not attached to a wall',fix:false});
    });
    for(const l of draft.lights||[])if(l.x<0||l.y<0||l.x>p.width||l.y>p.height)issues.push({kind:'outside',label:l.id+' is outside the plan',fix:false});
    return issues.slice(0,200);
  }

  static repairGeometryIssue(draft,issue) {
    const walls=draft.plan.walls;
    if(!issue?.fix||!walls[issue.i])return false;
    if(issue.kind==='duplicate'||issue.kind==='zero'){walls.splice(issue.i,1);return true;}
    if(issue.kind==='gap'&&walls[issue.j]){
      walls[issue.i]['x'+issue.end]=walls[issue.j]['x'+issue.k];
      walls[issue.i]['y'+issue.end]=walls[issue.j]['y'+issue.k];
      return true;
    }
    return false;
  }

  static nearestGeometryWall(plan,x,y,maxDistance=Infinity) {
    let best=null;
    for(const w of plan.walls){
      if(w.divider||w.kind==='railing')continue;
      const dx=w.x2-w.x1,dy=w.y2-w.y1,len=Math.hypot(dx,dy);
      if(!len)continue;
      const t=Math.max(0,Math.min(1,((x-w.x1)*dx+(y-w.y1)*dy)/(len*len)));
      const px=w.x1+t*dx,py=w.y1+t*dy,d=Math.hypot(x-px,y-py);
      if(d<=maxDistance&&(!best||d<best.d))best={wall:w,x:px,y:py,d,len,t,angle:Math.atan2(dy,dx)*180/Math.PI};
    }
    return best;
  }

  static importedPlanFrame(p) {
    const {width:w,height:h,rotation:r}=p;
    const W=r===90||r===270?h:w,H=r===90||r===270?w:h;
    const rotate=(x,y)=>r===90?[h-y,x]:r===180?[w-x,h-y]:r===270?[y,w-x]:[x,y];
    const percent=(x,y)=>{const [a,b]=rotate(x,y);return {x:100*a/W,y:100*b/H};};
    const transform=r===90?'translate('+h+' 0) rotate(90)':r===180?'translate('+w+' '+h+') rotate(180)':r===270?'translate(0 '+w+') rotate(-90)':'';
    return {W,H,percent,transform};
  }

  // Cut intervals where a compatible, aligned opening lies on a wall.
  // Windows remain shadow blockers; passages and statically open doors do not.
  static importedWallSegments(p, shadow=false) {
    const out=[];
    for(const w of p.walls) {
      if(shadow&&(w.divider||w.kind==='railing'))continue;
      const dx=w.x2-w.x1,dy=w.y2-w.y1,len=Math.hypot(dx,dy);
      if(!len)continue;
      const ux=dx/len,uy=dy/len;
      const gaps=[];
      for(const o of p.openings) {
        if(o.type==='skylight'||(shadow&&!(o.type==='passage'||(o.type==='door'&&o.open))))continue;
        const angle=o.angle*Math.PI/180;
        if(Math.abs(ux*Math.sin(angle)-uy*Math.cos(angle))>.08)continue;
        const rx=o.x-w.x1,ry=o.y-w.y1;
        if(Math.abs(rx*uy-ry*ux)>Math.max(4,(w.thickness||8)/2+1))continue;
        const center=rx*ux+ry*uy;
        let low=center-o.length/2,high=center+o.length/2;
        if(shadow&&o.type==='door'&&o.dynamicAmount!=null&&o.motion!=='swing'){
          const gap=o.length*o.dynamicAmount;
          const forward=ux*Math.cos(angle)+uy*Math.sin(angle)>=0;
          if(forward!==o.flipH)low=high-gap;else high=low+gap;
        }
        const start=Math.max(0,low),end=Math.min(len,high);
        if(end>start)gaps.push([start,end]);
      }
      gaps.sort((a,b)=>a[0]-b[0]);
      const emit=(a,b)=>{if(b-a>.001)out.push({...w,x1:w.x1+ux*a,y1:w.y1+uy*a,x2:w.x1+ux*b,y2:w.y1+uy*b});};
      let cursor=0;
      for(const [a,b] of gaps){emit(cursor,a);cursor=Math.max(cursor,b);}
      emit(cursor,len);
    }
    if(shadow)for(const o of p.openings){
      if(o.type!=='door'||o.motion!=='swing'||!(o.dynamicAmount>0))continue;
      const a=o.angle*Math.PI/180,theta=o.dynamicAmount*Math.PI/2,l=o.length/2;
      const map=(x,y)=>{x*=o.flipH?-1:1;y*=o.flipV?-1:1;return {x:o.x+x*Math.cos(a)-y*Math.sin(a),y:o.y+x*Math.sin(a)+y*Math.cos(a)};};
      const hinge=map(-l,0),tip=map(-l+o.length*Math.cos(theta),-o.length*Math.sin(theta));
      out.push({x1:hinge.x,y1:hinge.y,x2:tip.x,y2:tip.y});
    }
    return out;
  }

  static importEasyFloorplan(source,floorId,base={}) {
    const floors=this.easyFloorplanFloors(source);
    const floor=floorId!=null?floors.find(f=>f.id===floorId):floors.find(f=>f.id===source.defaultFloor)||floors[0];
    if(!floor)throw Error('Floor not found.');
    const p=this.normalizeImportedPlan({...source,...floor, width:source.width,height:source.height,rotation:source.rotation,skin:source.skin,appearance:source.appearance,palette:source.palette});
    const frame=this.importedPlanFrame(p),positions={},labels={},sizes={},glows={},entities=[],canvasElements=[];
    let duplicates=0;
    for(const i of p.items) {
      if(i.entity.startsWith('sensor.')){
        canvasElements.push({id:'efp_sensor_'+canvasElements.length,type:'sensor',entity:i.entity,
          position:frame.percent(i.x,i.y),label:i.name||null,icon:i.icon||null,show_icon:i.showIcon});
        continue;
      }
      if(Object.hasOwn(positions,i.entity)){duplicates++;continue;}
      entities.push(i.entity);
      positions[i.entity]=frame.percent(i.x,i.y);
      if(i.name)labels[i.entity]=i.name;
      if(i.size)sizes[i.entity]=i.size;
      if(i.glow&&i.entity.startsWith('light.'))glows[i.entity]={enabled:true,shape:'round'};
    }
    const walls=this.importedWallSegments(p,true).map(w=>{
      const a=frame.percent(w.x1,w.y1),b=frame.percent(w.x2,w.y2);
      return {x1:a.x,y1:a.y,x2:b.x,y2:b.y};
    });
    const config={...base,type:'custom:spatial-light-color-card',entities,positions,aspect_ratio:frame.W+':'+frame.H,
      title:base.title||source.title||floor.name||'',floorplan_geometry:p,glow_walls:walls,
      label_overrides:labels,size_overrides:sizes,glow_overrides:glows,canvas_elements:canvasElements};
    delete config.easy_floorplan;delete config.easy_floorplan_floor;
    delete config.background_image;
    if(!entities.includes(config.default_entity))delete config.default_entity;
    return {config,duplicates};
  }

  static findEasyFloorplanCards(raw) {
    const cards=[];
    const visit=(x,path,depth)=>{
      if(!x||typeof x!=='object'||depth>25)return;
      if(x.type==='custom:easy-floorplan-card'){cards.push({config:x,label:(x.title||'Easy Floorplan')+' — '+path});return;}
      if(Array.isArray(x))x.forEach((v,i)=>visit(v,path+' / '+(i+1),depth+1));
      else for(const k of ['views','sections','cards','card'])if(x[k])visit(x[k],path+' / '+k,depth+1);
    };
    visit(raw,'Dashboard',0);return cards;
  }


  static doorOpenFraction(o,states) {
    if(o.type==='passage')return 1;
    if(o.type!=='door'||o.motion==='fixed')return 0;
    if(!o.entity)return o.open?1:0;
    const st=states?.[o.entity];
    if(!st||['unknown','unavailable'].includes(st.state))return 0;
    let amount;
    if(o.entity.startsWith('cover.')&&Number.isFinite(st.attributes?.current_position))
      amount=Math.max(0,Math.min(1,st.attributes.current_position/100));
    else if(['on','open','opening'].includes(st.state))amount=1;
    else if(['off','closed','closing'].includes(st.state))amount=0;
    else return 0;
    return o.invert?1-amount:amount;
  }

  static dynamicOpeningPlan(plan,states) {
    return {...plan,openings:plan.openings.map(o=>{
      if(o.type!=='door'||!o.entity)return o;
      const amount=this.doorOpenFraction(o,states);
      return {...o,open:amount>0,dynamicAmount:amount};
    })};
  }

  static planShadowWalls(p) {
    const frame=this.importedPlanFrame(p);
    return this.importedWallSegments(p,true).map(w=>{
      const a=frame.percent(w.x1,w.y1),b=frame.percent(w.x2,w.y2);
      return {x1:a.x,y1:a.y,x2:b.x,y2:b.y};
    });
  }

  _getEffectiveGlowWalls() {
    return this._dynamicGlowWalls||this._config.glow_walls||[];
  }

  _syncDynamicDoors(repaint=true) {
    const p=this._config.floorplan_geometry;
    if(!this._config.dynamic_doors||!p){this._dynamicPlan=null;this._dynamicGlowWalls=null;return false;}
    const next=SpatialLightColorCard.dynamicOpeningPlan(p,this._hass?.states);
    const key=JSON.stringify(next.openings.map(o=>o.dynamicAmount??null));
    if(key===this._dynamicDoorKey&&this._dynamicPlan)return false;
    this._dynamicDoorKey=key;this._dynamicPlan=next;
    const keyOf=w=>[w.x1,w.y1,w.x2,w.y2].map(v=>Math.round(v*1e5)).join(',');
    const old=new Set(SpatialLightColorCard.planShadowWalls(p).map(keyOf));
    const extra=(this._config.glow_walls||[]).filter(w=>!old.has(keyOf(w)));
    this._dynamicGlowWalls=[...SpatialLightColorCard.planShadowWalls(next),...extra];
    this._wallConfigVersion=(this._wallConfigVersion||0)+1;
    this._wallMaskPerEntity={};this._wallMaskCache?.clear();this._sharedFieldMasks?.clear();
    if(repaint){
      const svg=this.shadowRoot?.querySelector('.imported-floorplan');
      if(svg)svg.outerHTML=this._renderImportedPlan(next);
    }
    return true;
  }

  _renderImportedPlan(p=this._dynamicPlan||this._config.floorplan_geometry) {
    if(!p)return '';
    const {W,H,transform}=SpatialLightColorCard.importedPlanFrame(p);
    const skins={
      default:['var(--surface-primary)','var(--text-secondary)','var(--text-primary)','#a0a0a0','var(--accent-primary)',8],
      odnetnin:['#fffdf7','#3b3b3b','#3b3b3b','#b9b3a7','#e4444c',10],
      pastel:['#fdf7f9','#8b8296','#4a4453','#d8cfe0','#a8c8ec',7],
      tron:['#05080c','#7de3ff','#cdf6ff','#1e4b57','#22d3ee',5]
    };
    const [paper,ink,text,furn,accent,thickness]=p.appearance==='line-art'?['#fff','#222','#222','#aaa','#888',8]:skins[p.skin];
    const e=v=>this._escapeHtml(v);
    const line=(a,b,c,d,stroke=ink,extra='')=>'<line x1="'+a+'" y1="'+b+'" x2="'+c+'" y2="'+d+'" stroke="'+e(stroke)+'" '+extra+'/>';
    const label=(x,y,value,size,color=text,angle=0)=>'<text x="'+x+'" y="'+y+'" fill="'+e(color)+'" font-size="'+size+'" text-anchor="middle" dominant-baseline="central" transform="rotate('+angle+' '+x+' '+y+')">'+e(value)+'</text>';
    const area=p.areas.map(a=>'<polygon points="'+a.points.map(v=>v.x+','+v.y).join(' ')+'" fill="'+e(a.color||accent)+'" fill-opacity="'+a.opacity+'" stroke="'+e(a.borderColor||'none')+'" stroke-width="'+a.borderWidth+'"/>').join('');
    const walls=SpatialLightColorCard.importedWallSegments(p).map(w=>line(w.x1,w.y1,w.x2,w.y2,ink,'stroke-width="'+(w.divider?1:(w.thickness||thickness)*(w.kind==='railing'?.4:1))+'" '+(w.divider?'stroke-dasharray="5 4"':''))).join('');
    const openings=p.openings.map(o=>{
      if(o.type==='passage')return '';
      const l=o.length/2, mirror=' scale('+(o.flipH?-1:1)+' '+(o.flipV?-1:1)+')';
      let body;
      if(o.type==='door'&&o.motion==='swing'&&o.open){
        const theta=(o.dynamicAmount??1)*Math.PI/2;
        const tipX=-l+o.length*Math.cos(theta),tipY=-o.length*Math.sin(theta);
        body=line(-l,0,tipX,tipY,ink,'stroke-width="2"')+
          '<path d="M '+l+' 0 A '+o.length+' '+o.length+' 0 0 0 '+tipX+' '+tipY+'" fill="none" stroke="'+e(ink)+'" stroke-width="1" stroke-dasharray="3 3"/>';
      }else if(o.type==='door'&&o.open&&o.dynamicAmount!=null){
        body=o.dynamicAmount>=1?'':line(-l,0,l-o.length*o.dynamicAmount,0,ink,'stroke-width="3"');
      }
      else if(o.type==='window')body=line(-l,-2,l,-2,accent)+line(-l,2,l,2,accent)+line(-l,-3,-l,3)+line(l,-3,l,3);
      else if(o.type==='skylight')body='<rect x="'+(-l)+'" y="'+(-l/2)+'" width="'+o.length+'" height="'+l+'" fill="none" stroke="'+e(accent)+'" stroke-dasharray="3 3"/>';
      else body=line(-l,0,l,0,ink,'stroke-width="3"');
      return '<g transform="translate('+o.x+' '+o.y+') rotate('+o.angle+')'+mirror+'">'+body+'</g>';
    }).join('');
    const furniture=p.furniture.map(f=>{
      const c=e(f.color||furn),x=-f.w/2,y=-f.h/2;
      const def=Object.hasOwn(p.symbols||{},f.type)?p.symbols[f.type]
        :Object.hasOwn(SpatialLightColorCard.EASY_FLOORPLAN_SYMBOLS,f.type)?SpatialLightColorCard.EASY_FLOORPLAN_SYMBOLS[f.type]:null;
      const body=SpatialLightColorCard.renderImportedFurnitureSymbol(def,f.w,f.h,c)
        ||'<rect x="'+x+'" y="'+y+'" width="'+f.w+'" height="'+f.h+'" rx="2" fill="'+c+'" fill-opacity=".12" stroke="'+c+'" stroke-width="2"/>';
      return '<g transform="translate('+f.x+' '+f.y+') rotate('+f.angle+')'+(f.hand==='left'?' scale(-1 1)':'')+'">'+body+'</g>';
    }).join('');
    const names=p.areas.filter(a=>a.showName&&a.name).map(a=>label(a.points.reduce((s,v)=>s+v.x,0)/a.points.length,a.points.reduce((s,v)=>s+v.y,0)/a.points.length,a.name,a.labelSize)).join('');
    const texts=p.texts.map(t=>label(t.x,t.y,t.text,t.size,t.color||text,t.angle)).join('');
    const img=p.image?'<image href="'+e(p.image)+'" width="'+p.width+'" height="'+p.height+'" opacity="'+p.imageOpacity+'" preserveAspectRatio="'+(p.imageFit==='stretch'?'none':p.imageFit==='cover'?'xMidYMid slice':'xMidYMid meet')+'"/>':'';
    return '<svg class="imported-floorplan" aria-hidden="true" viewBox="0 0 '+W+' '+H+'" preserveAspectRatio="none"><g transform="'+transform+'"><rect width="'+p.width+'" height="'+p.height+'" fill="'+paper+'"/>'+img+area+furniture+walls+openings+names+texts+'</g></svg>';
  }


  static normalizeEasyFloorplanSource(raw) {
    if(!raw || typeof raw!=='object' || Array.isArray(raw))throw Error('easy_floorplan_source must be an object.');
    if(typeof raw.view!=='string'||!raw.view.trim())throw Error('easy_floorplan_source.view must identify a dashboard view.');
    if(raw.dashboard!=null&&typeof raw.dashboard!=='string')throw Error('Source dashboard must be a URL path.');
    if(raw.card_index!=null&&(!Number.isInteger(raw.card_index)||raw.card_index<0))throw Error('Source card_index must be a non-negative integer.');
    if(raw.floor!=null&&typeof raw.floor!=='string')throw Error('Source floor must be a floor ID.');
    return {view:raw.view.trim(),...(raw.dashboard?{dashboard:raw.dashboard.trim()}:{}),...(raw.card_index!=null?{card_index:raw.card_index}:{}),...(raw.floor!=null?{floor:raw.floor}:{})};
  }

  static resolveEasyFloorplanSource(dashboard,source) {
    const view=dashboard?.views?.find((v,i)=>(v.path||String(i))===source.view);
    if(!view)throw Error('Easy Floorplan source view not found: '+source.view);
    const cards=this.findEasyFloorplanCards(view);
    if(source.card_index==null&&cards.length>1)throw Error('Several Easy Floorplan cards found; set card_index (zero-based).');
    const card=cards[source.card_index??0]?.config;
    if(!card)throw Error('Easy Floorplan source card not found.');
    return card;
  }

  _stopFloorplanSourceWatch() {
    this._floorplanRequest=(this._floorplanRequest||0)+1;
    this._floorplanWatchRequest=(this._floorplanWatchRequest||0)+1;
    try{this._floorplanUnsubscribe?.();}catch(_){}
    this._floorplanUnsubscribe=null;
    this._floorplanConnection=null;
    if(this._floorplanReloadTimer)clearTimeout(this._floorplanReloadTimer);
    this._floorplanReloadTimer=null;
    this._floorplanLoading=false;
  }

  _watchFloorplanSource() {
    const connection=this._hass?.connection;
    if(!this.isConnected||!this._floorplanSource||!connection||connection===this._floorplanConnection)return;
    this._stopFloorplanSourceWatch();
    this._floorplanConnection=connection;
    const token=this._floorplanWatchRequest;
    if(typeof connection.subscribeEvents==='function'){
      Promise.resolve(connection.subscribeEvents(event=>{
        if(token!==this._floorplanWatchRequest)return;
        const path=event.data?.url_path||null;
        if(path!==(this._floorplanSource?.dashboard||null))return;
        if(this._floorplanReloadTimer)clearTimeout(this._floorplanReloadTimer);
        this._floorplanReloadTimer=setTimeout(()=>{this._floorplanReloadTimer=null;this._reloadFloorplanSource();},150);
      },'lovelace_updated')).then(unsub=>{
        if(this.isConnected&&token===this._floorplanWatchRequest)this._floorplanUnsubscribe=unsub;
        else unsub();
      }).catch(()=>{/* Manual refresh and reconnect still work. */});
    }
    this._reloadFloorplanSource();
  }

  _updateFloorplanSourceStatus() {
    const node=this.shadowRoot?.getElementById('floorplanSourceStatus');
    if(!node)return;
    node.hidden=!this._floorplanSource;
    const label=node.querySelector('span');
    if(label)label.textContent=this._floorplanError
      ? (this._floorplanHasPlan?'Using last loaded plan. ':'')+this._floorplanError
      : this._floorplanLoading?'Loading linked floor plan…':'Linked floor plan';
    const button=node.querySelector('button');
    if(button)button.disabled=!!this._floorplanLoading;
  }

  async _reloadFloorplanSource() {
    if(!this.isConnected||!this._floorplanSource||!this._hass?.callWS)return false;
    const request=++this._floorplanRequest,source=this._floorplanSource,base=this._floorplanLocalConfig;
    this._floorplanLoading=true;
    this._floorplanError=null;
    this._updateFloorplanSourceStatus();
    try{
      const dashboard=await this._hass.callWS({type:'lovelace/config',url_path:source.dashboard||null});
      if(request!==this._floorplanRequest||!this.isConnected)return false;
      const original=SpatialLightColorCard.resolveEasyFloorplanSource(dashboard,source);
      const imported=SpatialLightColorCard.importEasyFloorplan(original,source.floor??base.easy_floorplan_floor,base).config;
      const key=JSON.stringify(imported);
      if(this._floorplanHasPlan&&key===this._floorplanResolvedKey)return true;
      // Source owns drawing coordinates; receiving card owns control options.
      const nextEntities=new Set(imported.entities),oldEntities=new Set(this._config.entities||[]);
      this._cancelActiveInteractions();
      this._selectedLights=new Set([...this._selectedLights].filter(id=>nextEntities.has(id)));
      this._history=[];this._historyIndex=-1;
      // Geometry-only edits must not erase the light-state undo history.
      // Clear it only if entity membership changed and the recorded commands
      // may target fixtures no longer in this card.
      if(oldEntities.size!==nextEntities.size||[...oldEntities].some(id=>!nextEntities.has(id))){
        this._lightUndoStack=[];this._lightRedoStack=[];this._openUndoStep=null;this._expectedChanges?.clear();
      }
      this._floorplanResolvedKey=key;
      this._floorplanHasPlan=true;
      this._floorplanError=null;
      this._floorplanLoading=false;
      this._applyConfig(imported);
      return true;
    }catch(err){
      if(request!==this._floorplanRequest)return false;
      this._floorplanError=String(err?.message||err);
      return false;
    }finally{
      if(request===this._floorplanRequest){
        this._floorplanLoading=false;
        this._updateFloorplanSourceStatus();
      }
    }
  }

  /** Home Assistant integration */
  setConfig(config) {
    this._stopFloorplanSourceWatch();
    this._floorplanSource=null;
    this._floorplanError=null;
    this._floorplanHasPlan=false;this._floorplanResolvedKey=null;
    if(config.easy_floorplan_source){
      this._floorplanSource=SpatialLightColorCard.normalizeEasyFloorplanSource(config.easy_floorplan_source);
      this._floorplanLocalConfig=JSON.parse(JSON.stringify(config));
      this._selectedLights.clear();
      // No guessing or dispatch to stale entities before a source resolves.
      this._applyConfig({...config,entities:[],positions:{},default_entity:null,canvas_elements:[],floorplan_geometry:null,easy_floorplan:null});
      this._watchFloorplanSource();
      return;
    }
    this._floorplanLocalConfig=null;
    this._applyConfig(config);
  }

  _applyConfig(config) {
    if (config.easy_floorplan) config = SpatialLightColorCard.importEasyFloorplan(config.easy_floorplan,config.easy_floorplan_floor,config).config;
    if (!config.entities || !Array.isArray(config.entities)) {
      throw new Error('You must specify entities as an array');
    }

    const normalizedPositions = {};
    if (config.positions && typeof config.positions === 'object') {
      Object.entries(config.positions).forEach(([entity, pos]) => {
        if (!pos || typeof pos !== 'object') return;
        const x = typeof pos.x === 'number' ? pos.x : parseFloat(pos.x);
        const y = typeof pos.y === 'number' ? pos.y : parseFloat(pos.y);
        if (Number.isFinite(x) && Number.isFinite(y)) {
          normalizedPositions[entity] = { x, y };
        }
      });
    }

    let tempMin = null;
    let tempMax = null;
    if (Array.isArray(config.temperature_range) && config.temperature_range.length === 2) {
      const [minVal, maxVal] = config.temperature_range;
      tempMin = typeof minVal === 'number' ? minVal : parseFloat(minVal);
      tempMax = typeof maxVal === 'number' ? maxVal : parseFloat(maxVal);
    } else if (config.temperature_range && typeof config.temperature_range === 'object') {
      const { min, max } = config.temperature_range;
      tempMin = typeof min === 'number' ? min : parseFloat(min);
      tempMax = typeof max === 'number' ? max : parseFloat(max);
    }
    if (config.temperature_min != null && !Number.isNaN(parseFloat(config.temperature_min))) {
      tempMin = parseFloat(config.temperature_min);
    }
    if (config.temperature_max != null && !Number.isNaN(parseFloat(config.temperature_max))) {
      tempMax = parseFloat(config.temperature_max);
    }

    this._autoImageRatio=null;
    if(!config.show_multi_select)this._multiSelect=false;
    const backgroundImage = this._normalizeBackgroundImage(config.background_image);

    // Normalize light_size (can be number for pixels)
    const lightSize = config.light_size != null ? parseInt(config.light_size, 10) : 56;
    const normalizedLightSize = Number.isFinite(lightSize) && lightSize > 0 ? lightSize : 56;

    // Normalize size_overrides (per-entity sizes)
    const sizeOverrides = {};
    if (config.size_overrides && typeof config.size_overrides === 'object') {
      Object.entries(config.size_overrides).forEach(([entity, size]) => {
        const parsed = parseInt(size, 10);
        if (Number.isFinite(parsed) && parsed > 0) {
          sizeOverrides[entity] = parsed;
        }
      });
    }

    // Normalize icon_only_overrides (per-entity icon-only mode)
    const iconOnlyOverrides = {};
    if (config.icon_only_overrides && typeof config.icon_only_overrides === 'object') {
      Object.entries(config.icon_only_overrides).forEach(([entity, val]) => {
        iconOnlyOverrides[entity] = Boolean(val);
      });
    }

    this._config = {
      entities: config.entities,
      positions: normalizedPositions,
      title: config.title || '',
      canvas_height: config.canvas_height ?? 450,
      // Optional "W:H" (or "W/H", "1200x800", number). When set, the canvas
      // derives its height from its rendered width so percentage positions
      // keep pointing at the same spot of a floor plan at every card width.
      // Unset (default) keeps the fixed pixel canvas_height.
      aspect_ratio: this._normalizeAspectRatio(config.aspect_ratio),
      grid_size: config.grid_size ?? 25,
      label_mode: config.label_mode || 'smart',
      label_overrides: config.label_overrides || {},
      always_show_controls: config.always_show_controls || false,
      default_entity: config.default_entity || null,
      controls_below: config.controls_below !== false,
      floating_controls_draggable: config.floating_controls_draggable === true,
      floating_controls_hide_during_selection: config.floating_controls_hide_during_selection !== false,
      show_entity_icons: config.show_entity_icons !== false,
      // On/off toggle for the controlled lights, left of the sliders
      show_power_button: config.show_power_button !== false,
      switch_single_tap: config.switch_single_tap || false,
      // Undo/redo buttons in the control strip. `undo_external` also records
      // changes made outside the card (automations, other users) as steps.
      undo: config.undo === true,
      undo_external: config.undo_external !== false,
      mobile_controls_layout: config.mobile_controls_layout === 'centered' ? 'centered' : 'compact',
      // Selecting a group entity on the canvas also shows its on-canvas members as selected
      highlight_group_members: config.highlight_group_members !== false,
      // Draw group entities as a rounded diamond instead of a circle
      group_diamond: config.group_diamond !== false,
      // Single tap toggles lights; they join the selection only via marquee
      // drag (or a modifier-click on desktop).
      light_single_tap: config.light_single_tap || false,
      // When true (default), vertical touch swipes on the canvas scroll the
      // page and pinch zooms; rubber-band selection needs a deliberate
      // horizontal-ish drag. Set false to restore gesture-exclusive canvas.
      canvas_touch_scroll: config.canvas_touch_scroll !== false,
      selection_shape: ['lasso','hold_lasso'].includes(config.selection_shape) ? config.selection_shape : 'rectangle',
      show_multi_select: config.show_multi_select === true,
      relative_brightness: config.relative_brightness === true,
      show_save_scene: config.show_save_scene !== false,
      script_buttons: this._normalizeSelectionScripts(config.script_buttons),
      tap_room_to_select: config.tap_room_to_select === true,
      auto_room_detection: config.auto_room_detection === true,
      floating_controls_auto_place: config.floating_controls_auto_place === true,
      // The panel floats over the plan, so it is compact unless asked otherwise.
      floating_controls_compact: config.floating_controls_compact !== false,
      selection_zones: SpatialLightColorCard.normalizeSelectionZones(config.selection_zones),
      group_selection_exclusions: Array.isArray(config.group_selection_exclusions) ? config.group_selection_exclusions.filter(id => typeof id === 'string') : [],
      // 'auto' (default): follow the dashboard's Home Assistant theme —
      // including light themes and translucent/glass card backgrounds.
      // 'dark': the card's original fixed dark palette. 'light': a fixed
      // light palette. Fine-grained overrides live under `theme:`.
      theme_mode: ['auto', 'dark', 'light'].includes(config.theme_mode) ? config.theme_mode : 'auto',
      theme: this._normalizeThemeConfig(config.theme),
      icon_style: config.icon_style || 'mdi', // 'mdi' or 'emoji' (emoji kept as fallback only)
      temperature_min: Number.isFinite(tempMin) ? tempMin : null,
      temperature_max: Number.isFinite(tempMax) ? tempMax : null,
      background_image: backgroundImage,
      floorplan_geometry: SpatialLightColorCard.normalizeImportedPlan(config.floorplan_geometry),
      dynamic_doors: config.dynamic_doors === true,
      glow_renderer: config.glow_renderer === 'shared' ? 'shared' : 'individual',
      shared_field_resolution: Number.isFinite(Number(config.shared_field_resolution))?Math.max(96,Math.min(640,Math.round(Number(config.shared_field_resolution)))):192,
      shared_field_adaptive: config.shared_field_adaptive !== false,
      // Dissolve the light field from one state to the next (drags are never faded).
      shared_field_crossfade: config.shared_field_crossfade !== false,
      shared_field_backend: ['auto','cpu','worker','webgl'].includes(config.shared_field_backend)?config.shared_field_backend:'cpu',

      // Light size customization
      light_size: normalizedLightSize,
      size_overrides: sizeOverrides,

      // Minimal UI mode (hides circles completely except when selected)
      minimal_ui: config.minimal_ui || false,

      // Icon-only mode (shows just icons without filled circles)
      // Automatically enabled when minimal_ui is true
      icon_only_mode: config.minimal_ui || config.icon_only_mode || false,
      icon_only_overrides: iconOnlyOverrides,

      // Icon rotation (degrees, 0-360) and mirroring (horizontal/vertical/both/none)
      icon_rotation: Number.isFinite(Number(config.icon_rotation)) ? Number(config.icon_rotation) : 0,
      icon_rotation_overrides: this._normalizeNumberOverrides(config.icon_rotation_overrides),
      icon_mirror: ['horizontal', 'vertical', 'both'].includes(config.icon_mirror) ? config.icon_mirror : 'none',
      icon_mirror_overrides: this._normalizeMirrorOverrides(config.icon_mirror_overrides),

      // Directional glow configuration (minimal-ui mode)
      glow: this._normalizeGlowConfig(config.glow),
      glow_overrides: this._normalizeGlowOverrides(config.glow_overrides),

      // Color customization
      switch_on_color: config.switch_on_color || '#ffa500',
      switch_off_color: config.switch_off_color || '#3a3a3a',
      scene_color: config.scene_color || '#6366f1',
      binary_sensor_on_color: config.binary_sensor_on_color || '#4caf50',
      binary_sensor_off_color: config.binary_sensor_off_color || '#2a2a2a',
      color_overrides: config.color_overrides || {},

      // Color presets (array of hex color strings shown as quick-select circles)
      color_presets: Array.isArray(config.color_presets)
        ? config.color_presets.filter(c => typeof c === 'string' && c.trim()).map(c => c.trim())
        : [],
      show_live_colors: config.show_live_colors === true,
      group_presets: this._normalizeGroupPresets(config.group_presets, config.entities),
      show_matching_scenes: config.show_matching_scenes === true || config.always_show_scenes === true || (config.show_matching_scenes == null && config.show_save_scene === true),
      // With nothing selected, list every scene that involves this card's lights.
      always_show_scenes: config.always_show_scenes === true,
      // Home Assistant label put on scenes saved from the card ('' or false: none).
      scene_label: config.scene_label === false ? '' : (typeof config.scene_label === 'string' ? config.scene_label.trim().slice(0, 60) : 'Spatial Lights'),
      shuffle_colors: config.shuffle_colors !== false,
      scene_members: this._normalizeSceneMembers(config.scene_members),
      scene_previews: SpatialLightColorCard.normalizeScenePreviews(config.scene_previews),

      // Effect presets (array of {effect, icon?} shown as icon circles next to color presets)
      effect_presets: Array.isArray(config.effect_presets)
        ? config.effect_presets
            .filter(e => e && typeof e === 'object' && typeof e.effect === 'string' && e.effect.trim())
            .map(e => ({
              effect: e.effect.trim(),
              icon: (typeof e.icon === 'string' && e.icon.trim()) ? e.icon.trim() : 'mdi:auto-fix',
              lights: Array.isArray(e.lights) ? e.lights.filter(l => typeof l === 'string' && l.trim()).map(l => l.trim()) : [],
              filter_default: ['any', 'all'].includes(e.filter_default) ? e.filter_default : '',
              filter_selected: ['any', 'all'].includes(e.filter_selected) ? e.filter_selected : '',
            }))
        : [],
      // Effect filtering mode: 'any' = show if available on any light, 'all' = only if on all lights
      effect_filter_default: ['any', 'all'].includes(config.effect_filter_default) ? config.effect_filter_default : 'any',
      effect_filter_selected: ['any', 'all'].includes(config.effect_filter_selected) ? config.effect_filter_selected : 'all',

      // Adaptive Lighting toggle button (basnijholt/adaptive-lighting
      // integration). Opt-in: `adaptive_lighting: true` or `{enabled: true}`;
      // the AL switch is auto-detected unless pinned with `switch`.
      adaptive_lighting: this._normalizeAdaptiveLighting(config.adaptive_lighting),

      // Canvas elements (non-entity elements: links, sensors, templates)
      canvas_elements: this._normalizeCanvasElements(config.canvas_elements),

      // Custom CSS injection (global string appended to shadow DOM styles)
      custom_css: typeof config.custom_css === 'string' ? config.custom_css : '',

      // Per-entity inline style overrides (entity_id → CSS properties string)
      style_overrides: this._normalizeStyleOverrides(config.style_overrides),

      // Glow walls — line segments or boxes that block glow from expanding
      glow_walls: this._normalizeGlowWalls(config.glow_walls),
    };

    // Bump wall config version to invalidate per-entity wall mask caches
    this._disposeSharedBackend();this._sharedWorkerFailed=false;this._sharedGPUFailed=false;
    this._dynamicDoorKey=null;this._dynamicPlan=null;this._dynamicGlowWalls=null;
    this._sharedFieldMasks?.clear();this._sharedFieldBuffers=null;this._sharedFieldLastKey=null;
    this._wallConfigVersion = (this._wallConfigVersion || 0) + 1;
    this._wallMaskPerEntity = {};
    if (this._wallMaskCache) this._wallMaskCache.clear();

    this._gridSize = this._config.grid_size;

    // Position-editing mode is deliberately NOT read from config. Configs
    // saved by older versions may still carry `_edit_positions`/`_editor_id`
    // — those are ignored here (the editor strips them on its next save),
    // so polluted dashboards heal back to normal tap behavior.

    this._initializePositions();

    // Clear caches on config change
    this._canvasElementCache = null;
    this._sceneCatalog=null;
    this._cardLightsCache=null;
    this._sceneLabelLookup=null;
    this._scenePreviewLastScan=0;
    this._customMaskCache = null;
    this._wallMaskCache = null;
    this._alSwitchCache = null;
    this._alSwitchId = null;

    // Re-render if hass is already available (config changed after first render)
    if (this._hass) {
      this._renderAll();
    }
  }

  _normalizeNumberOverrides(obj) {
    const result = {};
    if (obj && typeof obj === 'object') {
      Object.entries(obj).forEach(([entity, val]) => {
        const num = Number(val);
        if (Number.isFinite(num)) result[entity] = num;
      });
    }
    return result;
  }

  /**
   * Normalize the `adaptive_lighting` config. Accepts `true` (show the
   * button, auto-detect the switch), an options object (needs
   * `enabled: true`), or nothing/`false` (hidden — the default). All
   * apply-call options mirror the adaptive_lighting.apply service fields.
   */
  _normalizeAdaptiveLighting(raw) {
    const o = (raw && typeof raw === 'object') ? raw : {};
    const transition = Number(o.transition);
    return {
      enabled: raw === true || o.enabled === true,
      switch: typeof o.switch === 'string' ? o.switch.trim() : '',
      name: (typeof o.name === 'string' && o.name.trim()) ? o.name.trim() : 'Adaptive',
      icon: (typeof o.icon === 'string' && o.icon.trim()) ? o.icon.trim() : 'mdi:theme-light-dark',
      transition: Number.isFinite(transition) && transition >= 0 ? transition : null,
      turn_on_lights: o.turn_on_lights === true,
      adapt_brightness: o.adapt_brightness !== false,
      adapt_color: o.adapt_color !== false,
      prefer_rgb_color: o.prefer_rgb_color === true,
      clear_manual_control: o.clear_manual_control !== false,
    };
  }

  _normalizeMirrorOverrides(obj) {
    const result = {};
    if (obj && typeof obj === 'object') {
      Object.entries(obj).forEach(([entity, val]) => {
        if (['horizontal', 'vertical', 'both', 'none'].includes(val)) {
          result[entity] = val;
        }
      });
    }
    return result;
  }

  /** Valid glow shape names. */
  static get GLOW_SHAPES() {
    return ['cone', 'semicone', 'round', 'oval', 'beam', 'spotlight', 'bar', 'custom'];
  }

  /** Valid glow falloff modes. */
  static get GLOW_FALLOFFS() {
    return ['smooth', 'linear', 'exponential', 'sharp', 'uniform'];
  }

  /** Normalize a single glow config object, filling in defaults. */

  static normalizeGlowSize(value,fallback) {
    if(typeof value==='string'&&/^\s*\d+(?:\.\d+)?%\s*$/.test(value)){
      const p=parseFloat(value);return p>0&&p<=500?p+'%':fallback;
    }
    const n=Number(value);return Number.isFinite(n)&&n>0?n:fallback;
  }

  static resolveGlowSize(value,canvasWidth,fallback) {
    return typeof value==='string'&&value.endsWith('%')
      ? Math.max(1,parseFloat(value)*canvasWidth/100)
      : Number.isFinite(value)&&value>0?value:fallback;
  }

  _normalizeGlowConfig(obj) {
    const defaults = {
      enabled: false,
      shape: 'cone',            // cone, semicone, round, oval, beam, spotlight, bar
      direction: 0,             // 0=down, 90=right, 180=up, 270=left
      length: 80,               // max length in px (height for directional shapes, diameter for round)
      width: 60,                // spread width in px
      intensity: 0.7,           // max opacity (0-1)
      blur: 12,                 // blur radius in px
      offset_x: 0,              // horizontal offset from center
      offset_y: 0,              // vertical offset from center
      spread: 1.5,              // far-end width multiplier (1=no spread)
      start_width: 0,           // 0-1: width fraction at origin (0=point, 0.5=half-width) — used by semicone
      scale_with_brightness: true,
      color: null,              // null = use entity color
      edge_softness: 0,         // 0-1: how soft/feathered the edges of the shape are
      falloff: 'smooth',        // smooth, linear, exponential, sharp — gradient curve
      gradient_stops: null,     // custom array of [position%, opacity] e.g. [[0, 1], [50, 0.3], [100, 0]]
      custom_shape: null,       // polar coords: [[angle°, radius 0-1], ...] — used with shape:'custom'
    };
    if (!obj || typeof obj !== 'object') return defaults;
    return {
      enabled: obj.enabled === true,
      shape: SpatialLightColorCard.GLOW_SHAPES.includes(obj.shape) ? obj.shape : defaults.shape,
      direction: Number.isFinite(Number(obj.direction)) ? Number(obj.direction) : defaults.direction,
      length: SpatialLightColorCard.normalizeGlowSize(obj.length,defaults.length),
      width: SpatialLightColorCard.normalizeGlowSize(obj.width,defaults.width),
      intensity: Number.isFinite(Number(obj.intensity)) ? Math.max(0, Math.min(1, Number(obj.intensity))) : defaults.intensity,
      blur: Number.isFinite(Number(obj.blur)) && Number(obj.blur) >= 0 ? Number(obj.blur) : defaults.blur,
      offset_x: Number.isFinite(Number(obj.offset_x)) ? Number(obj.offset_x) : defaults.offset_x,
      offset_y: Number.isFinite(Number(obj.offset_y)) ? Number(obj.offset_y) : defaults.offset_y,
      spread: Number.isFinite(Number(obj.spread)) && Number(obj.spread) > 0 ? Number(obj.spread) : defaults.spread,
      start_width: Number.isFinite(Number(obj.start_width)) ? Math.max(0, Math.min(1, Number(obj.start_width))) : defaults.start_width,
      scale_with_brightness: obj.scale_with_brightness !== false,
      color: typeof obj.color === 'string' && obj.color.trim() ? obj.color.trim() : null,
      edge_softness: Number.isFinite(Number(obj.edge_softness)) ? Math.max(0, Math.min(1, Number(obj.edge_softness))) : defaults.edge_softness,
      falloff: SpatialLightColorCard.GLOW_FALLOFFS.includes(obj.falloff) ? obj.falloff : defaults.falloff,
      gradient_stops: this._normalizeGradientStops(obj.gradient_stops),
      custom_shape: this._normalizeCustomShape(obj.custom_shape),
    };
  }

  /** Normalize custom gradient stops: array of [position%, opacity] tuples. */
  _normalizeGradientStops(stops) {
    if (!Array.isArray(stops) || stops.length < 2) return null;
    const result = [];
    for (const stop of stops) {
      if (!Array.isArray(stop) || stop.length < 2) continue;
      const pos = Number(stop[0]);
      const opacity = Number(stop[1]);
      if (Number.isFinite(pos) && Number.isFinite(opacity)) {
        result.push([Math.max(0, Math.min(100, pos)), Math.max(0, Math.min(1, opacity))]);
      }
    }
    return result.length >= 2 ? result : null;
  }

  /**
   * Normalize custom_shape: array of [angleDeg, radiusFraction] polar points.
   * Angle 0 = forward direction (down by default), clockwise.
   * Radius 0 = center, 1 = full extent.
   * Minimum 3 points required to define a shape.
   */
  _normalizeCustomShape(shape) {
    if (!Array.isArray(shape) || shape.length < 3) return null;
    const result = [];
    for (const point of shape) {
      if (!Array.isArray(point) || point.length < 2) continue;
      const angle = Number(point[0]);
      const radius = Number(point[1]);
      if (Number.isFinite(angle) && Number.isFinite(radius)) {
        result.push([((angle % 360) + 360) % 360, Math.max(0, Math.min(2, radius))]);
      }
    }
    return result.length >= 3 ? result : null;
  }

  /**
   * Build a smooth clip-path polygon string from custom shape polar coordinates.
   * Interpolates between defined points with cosine smoothing for organic shapes.
   * Returns a CSS polygon() value string.
   */
  _buildCustomShapePolygon(customShape) {
    const sorted = [...customShape].sort((a, b) => a[0] - b[0]);

    // Generate interpolated points every 5° for a smooth curve (72 points)
    const numPoints = 72;
    const points = [];

    for (let i = 0; i < numPoints; i++) {
      const angleDeg = (i / numPoints) * 360;
      const radius = this._interpolateCustomRadius(sorted, angleDeg);

      // Convert polar to cartesian percentage coordinates.
      // Convention: 0° = down (+y), 90° = right (+x), clockwise.
      const angleRad = (angleDeg * Math.PI) / 180;
      const x = 50 + radius * 50 * Math.sin(angleRad);
      const y = 50 + radius * 50 * Math.cos(angleRad);
      points.push(`${x.toFixed(2)}% ${y.toFixed(2)}%`);
    }

    return points.join(', ');
  }

  /**
   * Cosine-interpolate the radius at a given angle between surrounding
   * defined points in a sorted polar shape array.
   */
  _interpolateCustomRadius(sortedPoints, angleDeg) {
    const n = sortedPoints.length;
    const angle = ((angleDeg % 360) + 360) % 360;

    // Find the two points surrounding the target angle
    let beforeIdx = n - 1;
    let afterIdx = 0;

    for (let i = 0; i < n; i++) {
      if (sortedPoints[i][0] > angle) {
        afterIdx = i;
        beforeIdx = (i - 1 + n) % n;
        break;
      }
      if (i === n - 1) {
        beforeIdx = n - 1;
        afterIdx = 0;
      }
    }

    const before = sortedPoints[beforeIdx];
    const after = sortedPoints[afterIdx];

    // Exact match
    if (Math.abs(before[0] - angle) < 0.01) return before[1];
    if (Math.abs(after[0] - angle) < 0.01) return after[1];

    // Interpolation parameter t (handles 360° wrap-around)
    let range = after[0] - before[0];
    if (range <= 0) range += 360;
    let diff = angle - before[0];
    if (diff < 0) diff += 360;
    const t = range > 0 ? diff / range : 0;

    // Cosine interpolation for smooth organic curves
    const t2 = (1 - Math.cos(t * Math.PI)) / 2;
    return before[1] * (1 - t2) + after[1] * t2;
  }

  /**
   * Get a cached canvas-generated mask data URL for a custom shape with soft edges.
   * The mask is a greyscale image where white = fully opaque, black = fully transparent.
   * The shape boundary follows the polar coordinates, and the edge_softness controls
   * how gradual the transition is from opaque interior to transparent exterior.
   */
  _getCustomShapeMaskUrl(customShape, edgeSoftness, glowSize) {
    if (!this._customMaskCache) this._customMaskCache = new Map();

    // Adaptive mask resolution: use smaller canvas for smaller glows
    const maskRes = glowSize <= 80 ? 128 : glowSize <= 160 ? 192 : 256;

    // Build cache key efficiently — avoid JSON.stringify on every call
    let key = `${maskRes}:${(edgeSoftness * 1000) | 0}:`;
    for (let i = 0; i < customShape.length; i++) {
      key += `${customShape[i][0]},${(customShape[i][1] * 1000) | 0};`;
    }
    if (this._customMaskCache.has(key)) {
      return this._customMaskCache.get(key);
    }

    const url = this._generateCustomShapeMask(customShape, edgeSoftness, maskRes);

    // Limit cache size to 32 entries
    if (this._customMaskCache.size >= 32) {
      const firstKey = this._customMaskCache.keys().next().value;
      this._customMaskCache.delete(firstKey);
    }
    this._customMaskCache.set(key, url);
    return url;
  }

  /**
   * Render a custom shape mask to a canvas and return a data URL.
   * For each pixel, computes the distance from center as a fraction of the
   * shape boundary radius at that angle, then applies a smooth fade zone
   * at the boundary controlled by edge_softness.
   *
   * @param {Array} customShape - sorted [angle°, radius 0-1] pairs
   * @param {number} edgeSoftness - 0-1: how wide the edge fade zone is
   * @returns {string} data URL for use as CSS mask-image
   */
  _generateCustomShapeMask(customShape, edgeSoftness, maskRes) {
    const size = maskRes || 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    const sorted = [...customShape].sort((a, b) => a[0] - b[0]);
    const cx = size / 2;
    const maxR = size / 2;

    // Pre-compute shape radii every 1° for faster per-pixel lookup
    const radiusLut = new Float32Array(360);
    for (let a = 0; a < 360; a++) {
      radiusLut[a] = this._interpolateCustomRadius(sorted, a) * maxR;
    }

    // Fade zone: edge_softness controls what fraction of the local radius is transition
    // 0.1 = very tight edge, 1.0 = fade starts from center
    const fadeRatio = Math.max(0.02, edgeSoftness * 0.6);

    const imgData = ctx.createImageData(size, size);
    const data = imgData.data;

    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        const dx = px - cx;
        const dy = py - cx;
        const dist = Math.sqrt(dx * dx + dy * dy);

        // Angle: 0° = down (+y), 90° = right (+x), clockwise
        // atan2(dx, dy) gives angle from +y axis (down), clockwise
        let angleDeg = Math.atan2(dx, dy) * 180 / Math.PI;
        if (angleDeg < 0) angleDeg += 360;

        // Look up shape boundary radius (linear interpolation between 1° steps)
        const aFloor = Math.floor(angleDeg) % 360;
        const aCeil = (aFloor + 1) % 360;
        const aFrac = angleDeg - Math.floor(angleDeg);
        const shapeR = radiusLut[aFloor] * (1 - aFrac) + radiusLut[aCeil] * aFrac;

        // Fade zone width proportional to shape radius at this angle
        const fadeWidth = shapeR * fadeRatio;

        let alpha;
        if (fadeWidth < 0.5) {
          // Essentially no softness — hard edge
          alpha = dist <= shapeR ? 255 : 0;
        } else {
          // Solid interior, smooth fade at boundary, transparent exterior
          const innerR = shapeR - fadeWidth;
          const outerR = shapeR + fadeWidth * 0.3; // slight overshoot for very soft look

          if (dist <= innerR) {
            alpha = 255;
          } else if (dist >= outerR) {
            alpha = 0;
          } else {
            // Smoothstep (hermite) for organic falloff
            const t = (dist - innerR) / (outerR - innerR);
            const s = t * t * (3 - 2 * t);
            alpha = Math.round(255 * (1 - s));
          }
        }

        const idx = (py * size + px) * 4;
        data[idx] = 255;
        data[idx + 1] = 255;
        data[idx + 2] = 255;
        data[idx + 3] = alpha; // alpha channel controls mask visibility
      }
    }

    ctx.putImageData(imgData, 0, 0);
    return canvas.toDataURL('image/png');
  }

  /**
   * Test whether a ray from (ox,oy) toward (px,py) is blocked by segment (ax,ay)-(bx,by)
   * before reaching the target pixel. Uses parametric ray-segment intersection.
   * Returns true if the segment blocks the line of sight.
   */
  _isRayBlockedBySegment(ox, oy, px, py, ax, ay, bx, by) {
    const dx = px - ox;
    const dy = py - oy;
    const ex = bx - ax;
    const ey = by - ay;

    const denom = dx * ey - dy * ex;
    if (Math.abs(denom) < 1e-10) return false; // parallel

    const t = ((ax - ox) * ey - (ay - oy) * ex) / denom; // ray parameter
    const u = ((ax - ox) * dy - (ay - oy) * dx) / denom; // segment parameter

    // t in (0,1): hit is between light and pixel
    // u in [0,1]: hit is on the wall segment
    return t > 0.005 && t < 0.995 && u >= 0 && u <= 1;
  }

  /**
   * Get a cached wall shadow mask for a specific light + wall configuration.
   * The mask is white where the light is visible, transparent where walls cast shadows.
   *
   * @param {Array} wallSegments - wall segments in mask pixel coordinates [{ax,ay,bx,by}]
   * @param {number} lightX - light x position in mask pixels
   * @param {number} lightY - light y position in mask pixels
   * @param {number} maskSize - mask resolution (pixels)
   * @param {string} cacheExtra - additional cache key component (e.g., glow element size)
   * @returns {string} data URL for CSS mask-image
   */
  _getWallShadowMaskUrl(wallSegments, lightX, lightY, maskSize, cacheExtra) {
    if (!this._wallMaskCache) this._wallMaskCache = new Map();

    // Build cache key with integer-rounded coordinates to improve hit rate
    // while maintaining sufficient precision for visual quality
    let key = `${lightX | 0},${lightY | 0}:${maskSize}:`;
    for (let i = 0; i < wallSegments.length; i++) {
      const s = wallSegments[i];
      key += `${s.ax | 0},${s.ay | 0},${s.bx | 0},${s.by | 0}|`;
    }
    if (cacheExtra) key += cacheExtra;

    if (this._wallMaskCache.has(key)) {
      return this._wallMaskCache.get(key);
    }

    const url = this._generateWallShadowMask(wallSegments, lightX, lightY, maskSize);

    if (this._wallMaskCache.size >= 64) {
      const firstKey = this._wallMaskCache.keys().next().value;
      this._wallMaskCache.delete(firstKey);
    }
    this._wallMaskCache.set(key, url);
    return url;
  }

  /**
   * Generate a wall shadow mask using polygon-based shadow casting.
   * For each wall segment, computes a shadow trapezoid extending away from
   * the light and fills it using Canvas 2D's GPU-accelerated, anti-aliased
   * path rendering. The glow element's own blur filter provides natural
   * penumbra, so no additional blur pass is needed on the mask.
   */
  _generateWallShadowMask(wallSegments, lightX, lightY, maskSize) {
    const canvas = document.createElement('canvas');
    canvas.width = maskSize;
    canvas.height = maskSize;
    const ctx = canvas.getContext('2d');

    // Start fully lit (white opaque)
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, maskSize, maskSize);

    // Draw shadow polygons: erase where walls block line-of-sight
    // destination-out compositing removes destination pixels under the filled shape
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'white';

    // Extend shadow rays well beyond the mask boundary
    const extend = maskSize * 3;

    for (let i = 0; i < wallSegments.length; i++) {
      const s = wallSegments[i];
      const ax = s.ax, ay = s.ay, bx = s.bx, by = s.by;

      // Direction vectors from light to each wall endpoint
      const dax = ax - lightX, day = ay - lightY;
      const dbx = bx - lightX, dby = by - lightY;
      const daLen = Math.sqrt(dax * dax + day * day);
      const dbLen = Math.sqrt(dbx * dbx + dby * dby);

      // Skip degenerate walls where an endpoint is on the light
      if (daLen < 0.5 || dbLen < 0.5) continue;

      // Extend endpoints away from light to form the far edge of the shadow
      const ax2 = ax + (dax / daLen) * extend;
      const ay2 = ay + (day / daLen) * extend;
      const bx2 = bx + (dbx / dbLen) * extend;
      const by2 = by + (dby / dbLen) * extend;

      // Shadow trapezoid: wall edge → extended shadow boundary
      // Canvas 2D automatically anti-aliases these edges
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(ax2, ay2);
      ctx.lineTo(bx2, by2);
      ctx.lineTo(bx, by);
      ctx.closePath();
      ctx.fill();
    }

    return canvas.toDataURL('image/png');
  }

  /**
   * Convert wall segments from canvas percentage coordinates to mask pixel coordinates,
   * relative to a glow element's local coordinate space.
   *
   * @param {Array} walls - [{x1,y1,x2,y2}] in canvas %
   * @param {number} lightXPct - light x position in canvas %
   * @param {number} lightYPct - light y position in canvas %
   * @param {number} glowWPx - glow element width in px
   * @param {number} glowHPx - glow element height in px
   * @param {number} canvasWPx - canvas width in px
   * @param {number} canvasHPx - canvas height in px
   * @param {number} maskSize - mask resolution
   * @param {number} lightMaskX - light x in mask pixels
   * @param {number} lightMaskY - light y in mask pixels
   * @returns {Array} [{ax,ay,bx,by}] in mask pixel coordinates
   */
  _convertWallsToMaskCoords(walls, lightXPct, lightYPct, glowWPx, glowHPx, canvasWPx, canvasHPx, maskSize, lightMaskX, lightMaskY, glowRotationDeg) {
    const result = [];
    // When the glow element has CSS rotation, the mask rotates with it.
    // Counter-rotate wall coordinates by -direction so shadows stay fixed in canvas space.
    const needsRotation = glowRotationDeg && glowRotationDeg !== 0;
    const rad = needsRotation ? -glowRotationDeg * Math.PI / 180 : 0;
    const cosR = needsRotation ? Math.cos(rad) : 1;
    const sinR = needsRotation ? Math.sin(rad) : 0;
    for (const w of walls) {
      // Wall endpoint in canvas pixels, relative to light
      let relX1 = (w.x1 - lightXPct) / 100 * canvasWPx;
      let relY1 = (w.y1 - lightYPct) / 100 * canvasHPx;
      let relX2 = (w.x2 - lightXPct) / 100 * canvasWPx;
      let relY2 = (w.y2 - lightYPct) / 100 * canvasHPx;

      // Counter-rotate wall positions into the glow element's local (pre-rotation) space
      if (needsRotation) {
        const rx1 = relX1 * cosR - relY1 * sinR;
        const ry1 = relX1 * sinR + relY1 * cosR;
        const rx2 = relX2 * cosR - relY2 * sinR;
        const ry2 = relX2 * sinR + relY2 * cosR;
        relX1 = rx1; relY1 = ry1;
        relX2 = rx2; relY2 = ry2;
      }

      // Convert to mask pixel coordinates
      const ax = lightMaskX + relX1 / glowWPx * maskSize;
      const ay = lightMaskY + relY1 / glowHPx * maskSize;
      const bx = lightMaskX + relX2 / glowWPx * maskSize;
      const by = lightMaskY + relY2 / glowHPx * maskSize;

      result.push({ ax, ay, bx, by });
    }
    return result;
  }

  /** Normalize per-entity glow overrides. Each value is a partial glow config. */
  _normalizeGlowOverrides(obj) {
    const result = {};
    if (!obj || typeof obj !== 'object') return result;
    Object.entries(obj).forEach(([entity, val]) => {
      if (!val || typeof val !== 'object') return;
      const o = {};
      if (val.enabled != null) o.enabled = val.enabled === true;
      if (val.direction != null && Number.isFinite(Number(val.direction))) o.direction = Number(val.direction);
      for(const k of ['length','width'])if(val[k]!=null){const n=SpatialLightColorCard.normalizeGlowSize(val[k],null);if(n!==null)o[k]=n;}
      if (val.intensity != null && Number.isFinite(Number(val.intensity))) o.intensity = Math.max(0, Math.min(1, Number(val.intensity)));
      if (val.blur != null && Number.isFinite(Number(val.blur)) && Number(val.blur) >= 0) o.blur = Number(val.blur);
      if (val.offset_x != null && Number.isFinite(Number(val.offset_x))) o.offset_x = Number(val.offset_x);
      if (val.offset_y != null && Number.isFinite(Number(val.offset_y))) o.offset_y = Number(val.offset_y);
      if (val.spread != null && Number.isFinite(Number(val.spread)) && Number(val.spread) > 0) o.spread = Number(val.spread);
      if (val.start_width != null && Number.isFinite(Number(val.start_width))) o.start_width = Math.max(0, Math.min(1, Number(val.start_width)));
      if (val.scale_with_brightness != null) o.scale_with_brightness = val.scale_with_brightness !== false;
      if (typeof val.color === 'string' && val.color.trim()) o.color = val.color.trim();
      if (SpatialLightColorCard.GLOW_SHAPES.includes(val.shape)) o.shape = val.shape;
      if (val.edge_softness != null && Number.isFinite(Number(val.edge_softness))) o.edge_softness = Math.max(0, Math.min(1, Number(val.edge_softness)));
      if (SpatialLightColorCard.GLOW_FALLOFFS.includes(val.falloff)) o.falloff = val.falloff;
      const gs = this._normalizeGradientStops(val.gradient_stops);
      if (gs) o.gradient_stops = gs;
      const cs = this._normalizeCustomShape(val.custom_shape);
      if (cs) o.custom_shape = cs;
      if (Object.keys(o).length > 0) result[entity] = o;
    });
    return result;
  }

  /** Normalize per-entity inline style overrides. Each value is a CSS properties string. */
  _normalizeStyleOverrides(obj) {
    const result = {};
    if (!obj || typeof obj !== 'object') return result;
    Object.entries(obj).forEach(([entity, val]) => {
      if (typeof val === 'string' && val.trim()) {
        result[entity] = val.trim();
      }
    });
    return result;
  }

  /**
   * Normalize glow_walls config. Supports line segments and boxes.
   * Line segment: [x1%, y1%, x2%, y2%] or {x1, y1, x2, y2}
   * Box: {x, y, width, height} — expanded to 4 line segments.
   * All coordinates in canvas percentage (0-100).
   * Returns array of {x1, y1, x2, y2} line segments.
   */
  _normalizeGlowWalls(walls) {
    if (!Array.isArray(walls)) return [];
    const segments = [];
    for (const wall of walls) {
      if (!wall) continue;

      // Array shorthand: [x1, y1, x2, y2]
      if (Array.isArray(wall)) {
        if (wall.length >= 4) {
          const [x1, y1, x2, y2] = wall.map(Number);
          if ([x1, y1, x2, y2].every(Number.isFinite)) {
            segments.push({ x1, y1, x2, y2 });
          }
        }
        continue;
      }

      if (typeof wall !== 'object') continue;

      // Box: {x, y, width, height} → 4 segments
      if (wall.x != null && wall.y != null && wall.width != null && wall.height != null) {
        const x = Number(wall.x), y = Number(wall.y);
        const w = Number(wall.width), h = Number(wall.height);
        if ([x, y, w, h].every(Number.isFinite)) {
          segments.push({ x1: x, y1: y, x2: x + w, y2: y });         // top
          segments.push({ x1: x + w, y1: y, x2: x + w, y2: y + h }); // right
          segments.push({ x1: x + w, y1: y + h, x2: x, y2: y + h }); // bottom
          segments.push({ x1: x, y1: y + h, x2: x, y2: y });         // left
        }
        continue;
      }

      // Line segment: {x1, y1, x2, y2}
      if (wall.x1 != null && wall.y1 != null && wall.x2 != null && wall.y2 != null) {
        const x1 = Number(wall.x1), y1 = Number(wall.y1);
        const x2 = Number(wall.x2), y2 = Number(wall.y2);
        if ([x1, y1, x2, y2].every(Number.isFinite)) {
          segments.push({ x1, y1, x2, y2 });
        }
      }
    }
    return segments;
  }

  /** Return the effective glow config for a specific entity (global merged with per-entity overrides). */
  _getGlowConfig(entity_id,canvasWidth) {
    const base=this._config.glow,override=this._config.glow_overrides[entity_id];
    const gc=override?{...base,...override}:base;
    if(typeof gc.width!=='string'&&typeof gc.length!=='string')return gc;
    const width=canvasWidth||this._els?.canvas?.clientWidth||500;
    return {...gc,width:SpatialLightColorCard.resolveGlowSize(gc.width,width,60),length:SpatialLightColorCard.resolveGlowSize(gc.length,width,80)};
  }

  /** Parse a CSS color string to {r, g, b}. Returns null if unparseable. */
  _parseColorToRGB(color) {
    if (!color || color === 'transparent') return null;

    // Handle rgb(r, g, b)
    const rgbMatch = color.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i);
    if (rgbMatch) return { r: parseInt(rgbMatch[1]), g: parseInt(rgbMatch[2]), b: parseInt(rgbMatch[3]) };

    // Handle #hex
    let hex = color;
    if (hex.startsWith('#')) {
      hex = hex.slice(1);
      if (hex.length === 3) hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
      if (hex.length === 6) {
        return {
          r: parseInt(hex.slice(0, 2), 16),
          g: parseInt(hex.slice(2, 4), 16),
          b: parseInt(hex.slice(4, 6), 16),
        };
      }
    }

    return null;
  }

  _normalizeCanvasElements(elements) {
    if (!Array.isArray(elements)) return [];
    return elements.map((el, idx) => {
      if (!el || typeof el !== 'object') return null;
      const type = el.type;
      if (!['link', 'sensor', 'template'].includes(type)) return null;

      // Position (required)
      const pos = el.position && typeof el.position === 'object'
        ? { x: Number.isFinite(parseFloat(el.position.x)) ? parseFloat(el.position.x) : 50, y: Number.isFinite(parseFloat(el.position.y)) ? parseFloat(el.position.y) : 50 }
        : { x: 50, y: 50 };

      // Auto-generate ID
      const id = el.id || `canvas_el_${idx}`;

      // Normalize action configs
      const normalizeAction = (action) => {
        if (!action || typeof action !== 'object') return null;
        const a = { action: action.action || 'none' };
        if (action.navigation_path) a.navigation_path = String(action.navigation_path);
        if (action.url_path) a.url_path = String(action.url_path);
        if (action.entity) a.entity = String(action.entity);
        if (action.service) a.service = String(action.service);
        if (action.service_data && typeof action.service_data === 'object') a.service_data = action.service_data;
        if (action.data && typeof action.data === 'object') a.data = action.data;
        return a;
      };

      // Normalize style
      const style = {};
      if (el.style && typeof el.style === 'object') {
        if (el.style.color) style.color = String(el.style.color);
        if (el.style.font_size != null) style.font_size = parseFloat(el.style.font_size) || 14;
        if (el.style.font_weight != null) style.font_weight = String(el.style.font_weight);
        if (el.style.opacity != null) {
          const op = parseFloat(el.style.opacity);
          if (Number.isFinite(op)) style.opacity = Math.max(0, Math.min(1, op));
        }
        if (el.style.text_shadow != null) style.text_shadow = String(el.style.text_shadow);
        if (el.style.background != null) style.background = String(el.style.background);
        if (el.style.border_radius != null) style.border_radius = String(el.style.border_radius);
        if (el.style.letter_spacing != null) style.letter_spacing = String(el.style.letter_spacing);
      }

      const base = {
        type,
        id,
        position: pos,
        label: el.label != null ? String(el.label) : null,
        show_background: el.show_background !== false,
        tap_action: normalizeAction(el.tap_action),
        hold_action: normalizeAction(el.hold_action),
        double_tap_action: normalizeAction(el.double_tap_action),
        style,
      };

      if (type === 'link') {
        base.icon = el.icon || 'mdi:link';
        base.size = parseInt(el.size, 10) || 40;
      } else if (type === 'sensor') {
        base.entity = el.entity || null;
        base.prefix = el.prefix != null ? String(el.prefix) : '';
        base.suffix = el.suffix !== undefined ? String(el.suffix) : null; // null = use unit_of_measurement
        base.show_icon = el.show_icon !== false;
        base.icon = el.icon || null; // null = use entity icon
        // Default tap to more-info for the sensor entity
        if (!base.tap_action && base.entity) {
          base.tap_action = { action: 'more-info', entity: base.entity };
        }
      } else if (type === 'template') {
        base.content = el.content || '';
        base.icon = el.icon || null;
      }

      return base;
    }).filter(Boolean);
  }

  /**
   * Accepts "16:9", "16/9", "1200x800", or a plain positive number
   * (width÷height). Returns { w, h } or null when unset/invalid.
   */
  _normalizeAspectRatio(value) {
    if (value == null || value === '') return null;
    if (typeof value === 'number') {
      return Number.isFinite(value) && value > 0 ? { w: value, h: 1 } : null;
    }
    const str = String(value).trim();
    if (/^\d+(\.\d+)?$/.test(str)) {
      const n = parseFloat(str);
      return n > 0 ? { w: n, h: 1 } : null;
    }
    const m = str.match(/^(\d+(?:\.\d+)?)\s*[:/xX×]\s*(\d+(?:\.\d+)?)$/);
    if (!m) return null;
    const w = parseFloat(m[1]);
    const h = parseFloat(m[2]);
    return w > 0 && h > 0 ? { w, h } : null;
  }

  /**
   * Appearance overrides (all optional). Color values are passed through as
   * CSS — invalid values are simply ignored by the browser.
   */
  _normalizeThemeConfig(obj) {
    const t = {};
    if (!obj || typeof obj !== 'object') return t;
    const colorKeys = [
      'card_background', 'canvas_background', 'controls_background',
      'text_color', 'secondary_text_color', 'accent_color', 'border_color',
      'grid_color', 'slider_track', 'label_background', 'label_text',
    ];
    for (const k of colorKeys) {
      if (typeof obj[k] === 'string' && obj[k].trim()) t[k] = obj[k].trim();
    }
    if (obj.border_radius != null && obj.border_radius !== '') {
      const n = parseFloat(obj.border_radius);
      t.border_radius = Number.isFinite(n) && String(n) === String(obj.border_radius).trim()
        ? `${n}px`
        : String(obj.border_radius).trim();
    }
    if (obj.glass != null) t.glass = !!obj.glass;
    if (obj.glass_blur != null) {
      const n = parseFloat(obj.glass_blur);
      if (Number.isFinite(n) && n >= 0) t.glass_blur = n;
    }
    return t;
  }

  /**
   * Theme token payload for :host. Every component in _styles() consumes
   * these tokens, so switching them re-skins the whole card:
   * - dark: the original fixed dark palette (bit-identical to the old look);
   * - auto: Home Assistant theme variables with the dark values as
   *   fallbacks — elevation surfaces are derived from the card background
   *   with color-mix so any theme (including translucent "glass" card
   *   backgrounds) produces coherent panels;
   * - light: a fixed light palette for a light card on any dashboard.
   * User `theme:` overrides are emitted last so they win within the rule.
   */
  _themeTokens() {
    const mode = this._config.theme_mode || 'auto';
    const t = this._config.theme || {};

    const palettes = {
      dark: `
        --surface-primary: #0a0a0a;
        --surface-secondary: #141414;
        --surface-tertiary: #1a1a1a;
        --surface-elevated: #1f1f1f;
        --text-primary: #ffffff;
        --text-secondary: rgba(255,255,255,0.7);
        --text-tertiary: rgba(255,255,255,0.45);
        --border-subtle: rgba(255,255,255,0.06);
        --border-medium: rgba(255,255,255,0.12);
        --accent-primary: #6366f1;
        --grid-dots: rgba(255,255,255,0.035);
        --shadow-sm: 0 1px 2px rgba(0,0,0,0.35);
        --shadow-md: 0 4px 8px rgba(0,0,0,0.45);
        --canvas-bg: var(--surface-primary);
        --controls-bg: rgba(20,20,20,0.95);
        --controls-below-bg: var(--surface-secondary);
        --header-bg: var(--surface-secondary);
        --label-bg: var(--surface-elevated);
        --label-text: var(--text-primary);
        --slider-track: var(--surface-tertiary);
        --light-off-bg: linear-gradient(135deg, #3a3a3a 0%, #2a2a2a 100%);
      `,
      light: `
        --surface-primary: #ffffff;
        --surface-secondary: #f4f4f5;
        --surface-tertiary: #ebebee;
        --surface-elevated: #e4e4e8;
        --text-primary: #1b1b1f;
        --text-secondary: rgba(0,0,0,0.65);
        --text-tertiary: rgba(0,0,0,0.42);
        --border-subtle: rgba(0,0,0,0.07);
        --border-medium: rgba(0,0,0,0.14);
        --accent-primary: #6366f1;
        --grid-dots: rgba(0,0,0,0.06);
        --shadow-sm: 0 1px 2px rgba(0,0,0,0.1);
        --shadow-md: 0 4px 10px rgba(0,0,0,0.14);
        --canvas-bg: var(--surface-primary);
        --controls-bg: rgba(250,250,250,0.95);
        --controls-below-bg: var(--surface-secondary);
        --header-bg: var(--surface-secondary);
        --label-bg: #ffffff;
        --label-text: var(--text-primary);
        --slider-track: #dcdce1;
        --light-off-bg: linear-gradient(135deg, #d7d7dc 0%, #c6c6cc 100%);
      `,
      auto: `
        --surface-primary: var(--ha-card-background, var(--card-background-color, #0a0a0a));
        --text-primary: var(--primary-text-color, #ffffff);
        --text-secondary: var(--secondary-text-color, rgba(255,255,255,0.7));
        --text-tertiary: color-mix(in srgb, var(--secondary-text-color, rgba(255,255,255,0.7)) 65%, transparent);
        --surface-secondary: color-mix(in srgb, var(--surface-primary) 95%, var(--text-primary));
        --surface-tertiary: color-mix(in srgb, var(--surface-primary) 90%, var(--text-primary));
        --surface-elevated: color-mix(in srgb, var(--surface-primary) 87%, var(--text-primary));
        --border-subtle: color-mix(in srgb, var(--divider-color, rgba(127,127,127,0.4)) 50%, transparent);
        --border-medium: var(--divider-color, rgba(127,127,127,0.4));
        --accent-primary: var(--primary-color, #6366f1);
        --grid-dots: color-mix(in srgb, var(--text-primary) 5%, transparent);
        --shadow-sm: 0 1px 2px rgba(0,0,0,0.25);
        --shadow-md: 0 4px 8px rgba(0,0,0,0.3);
        --radius-lg: var(--ha-card-border-radius, 12px);
        --canvas-bg: transparent;
        --controls-bg: color-mix(in srgb, var(--surface-elevated) 94%, transparent);
        --controls-below-bg: var(--surface-secondary);
        --header-bg: var(--surface-secondary);
        --label-bg: var(--surface-elevated);
        --label-text: var(--text-primary);
        --slider-track: var(--surface-tertiary);
        --light-off-bg: linear-gradient(135deg,
          color-mix(in srgb, var(--text-primary) 24%, var(--surface-primary)) 0%,
          color-mix(in srgb, var(--text-primary) 16%, var(--surface-primary)) 100%);
      `,
    };

    const overrides = [];
    if (t.card_background) overrides.push(`--surface-primary: ${t.card_background};`);
    if (t.canvas_background) overrides.push(`--canvas-bg: ${t.canvas_background};`);
    if (t.controls_background) {
      overrides.push(`--controls-bg: ${t.controls_background};`);
      overrides.push(`--controls-below-bg: ${t.controls_background};`);
    }
    if (t.text_color) overrides.push(`--text-primary: ${t.text_color};`);
    if (t.secondary_text_color) overrides.push(`--text-secondary: ${t.secondary_text_color};`);
    if (t.accent_color) overrides.push(`--accent-primary: ${t.accent_color};`);
    if (t.border_color) {
      overrides.push(`--border-medium: ${t.border_color};`);
      overrides.push(`--border-subtle: color-mix(in srgb, ${t.border_color} 55%, transparent);`);
    }
    if (t.grid_color) overrides.push(`--grid-dots: ${t.grid_color};`);
    if (t.border_radius) overrides.push(`--radius-lg: ${t.border_radius};`);
    if (t.slider_track) overrides.push(`--slider-track: ${t.slider_track};`);
    if (t.glass) {
      const blur = t.glass_blur != null ? t.glass_blur : 16;
      const base = t.controls_background || 'var(--surface-elevated)';
      overrides.push(`--controls-bg: color-mix(in srgb, ${base} 60%, transparent);`);
      overrides.push(`--controls-below-bg: color-mix(in srgb, ${base} 50%, transparent);`);
      overrides.push(`--header-bg: color-mix(in srgb, var(--surface-secondary) 55%, transparent);`);
      overrides.push(`--label-bg: color-mix(in srgb, var(--surface-elevated) 70%, transparent);`);
      overrides.push(`--controls-backdrop: blur(${blur}px) saturate(150%);`);
      overrides.push(`--controls-below-backdrop: blur(${blur}px) saturate(150%);`);
      overrides.push(`--header-backdrop: blur(${blur}px) saturate(150%);`);
    }
    if (t.label_background) overrides.push(`--label-bg: ${t.label_background};`);
    if (t.label_text) overrides.push(`--label-text: ${t.label_text};`);

    return (palettes[mode] || palettes.auto) + overrides.join('\n        ');
  }

  _normalizeBackgroundImage(value) {
    if (!value) return null;
    if (typeof value === 'string') {
      const url = value.trim();
      return url ? { url } : null;
    }
    if (typeof value === 'object') {
      const url = typeof value.url === 'string' ? value.url.trim() : '';
      const size = typeof value.size === 'string' ? value.size.trim() : '';
      const position = typeof value.position === 'string' ? value.position.trim() : '';
      const repeat = typeof value.repeat === 'string' ? value.repeat.trim() : '';
      const blend = typeof value.blend_mode === 'string' ? value.blend_mode.trim() : '';
      const opacity = typeof value.opacity === 'number' ? value.opacity : (typeof value.opacity === 'string' ? parseFloat(value.opacity) : NaN);
      if (!url && !size && !position && !repeat && !blend && isNaN(opacity)) return null;
      const normalized = {};
      if (url) normalized.url = url;
      if(value.auto_aspect===true)normalized.auto_aspect=true;
      if (size) normalized.size = size;
      if (position) normalized.position = position;
      if (repeat) normalized.repeat = repeat;
      if (blend) normalized.blend_mode = blend;
      if (!isNaN(opacity)) normalized.opacity = Math.max(0, Math.min(1, opacity));
      return normalized;
    }
    return null;
  }


  _applyAutoImageAspect() {
    const bg=this._config.background_image,canvas=this._els?.canvas;
    const token=(this._autoAspectToken||0)+1;this._autoAspectToken=token;
    if(!canvas||this._config.aspect_ratio||this._config.floorplan_geometry||!bg?.auto_aspect||!bg.url)return;
    const img=new Image();
    img.onload=()=>{
      if(this._autoAspectToken!==token||canvas!==this._els.canvas||!img.naturalWidth||!img.naturalHeight)return;
      canvas.style.aspectRatio=img.naturalWidth+' / '+img.naturalHeight;canvas.style.height='auto';
      this._autoImageRatio={w:img.naturalWidth,h:img.naturalHeight};
      this._updateAllGlows();this._positionFloatingControls();
    };
    img.src=bg.url;
  }

  _canvasBackgroundStyle() {
    const bg = this._config.background_image;
    if (!bg) return '';
    const vars = [];
    if (bg.url) {
      const escaped = String(bg.url).replace(/"/g, '%22').replace(/'/g, "\\'");
      vars.push(`--canvas-background-image:url('${escaped}')`);
    }
    if (bg.auto_aspect && !this._config.aspect_ratio) vars.push('--canvas-background-size:contain');
    else if (bg.size) vars.push(`--canvas-background-size:${bg.size}`);
    if (bg.position) vars.push(`--canvas-background-position:${bg.position}`);
    if (bg.repeat) vars.push(`--canvas-background-repeat:${bg.repeat}`);
    if (bg.blend_mode) vars.push(`--canvas-background-blend-mode:${bg.blend_mode}`);
    if (bg.opacity !== undefined && bg.opacity !== null) vars.push(`--canvas-background-opacity:${bg.opacity}`);
    return vars.join('; ');
  }

  set hass(hass) {
    const prev = this._hass;
    this._hass = hass;
    if(this._floorplanSource)this._watchFloorplanSource();
    if (!prev) {
      this._renderAll();
      this._initZigbeeGroupTracking();
      return;
    }
    // History and service targeting always see each state transition
    // immediately. Only the visual work is coalesced to an animation frame.
    this._trackExternalChanges(prev,hass);
    this._settleGesturePreview(prev,hass);
    if(this._pendingSceneLabels?.size)this._labelSavedScenes();
    const relevant=this._isRelevantHassChange(prev,hass);
    this._queueHassVisualUpdate(relevant);
  }

  _queueHassVisualUpdate(relevant) {
    this._hassVisualDirty=!!(this._hassVisualDirty||relevant);
    if(this._hassVisualRaf!=null)return;
    this._hassVisualRaf=requestAnimationFrame(()=>{
      this._hassVisualRaf=null;
      const dirty=this._hassVisualDirty;this._hassVisualDirty=false;
      if(!this.isConnected)return;
      if(dirty)this.updateLights(true);
      else {
        this._refreshEntityIcons();
        if((this._config.show_matching_scenes||this._config.show_save_scene)&&(this._selectedLights.size||this._config.always_show_scenes))this._refreshGroupPresets();
      }
    });
  }

  _cancelHassVisualUpdate() {
    if(this._hassVisualRaf!=null)cancelAnimationFrame(this._hassVisualRaf);
    this._hassVisualRaf=null;this._hassVisualDirty=false;
  }

  _isRelevantHassChange(prev, next) {
    if (!prev || !next || !prev.states || !next.states) return true;
    if(this._config.dynamic_doors&&(this._config.floorplan_geometry?.openings||[]).some(o=>o.entity&&prev.states[o.entity]!==next.states[o.entity]))return true;
    const ents = this._config.entities || [];
    for (let i = 0; i < ents.length; i++) {
      if (prev.states[ents[i]] !== next.states[ents[i]]) return true;
    }
    // Group member state can affect protected dispatch, scene membership and
    // relative brightness even if that fixture has no separate canvas icon.
    const watched=new Set(this._config.default_entity?[this._config.default_entity]:[]);
    for(const id of this._selectedLights||[])watched.add(id);
    for(const id of [...watched]){
      for(const child of this._expandGroupMembers(id))watched.add(child);
    }
    for(const id of watched)if(prev.states[id]!==next.states[id])return true;
    const ces = this._config.canvas_elements || [];
    for (let i = 0; i < ces.length; i++) {
      const ce = ces[i];
      if (ce && ce.entity && prev.states[ce.entity] !== next.states[ce.entity]) return true;
      // Sensors fall back to icon, prefix, suffix from the entity attributes;
      // the `entity` check above covers them.
    }
    // The adaptive-lighting switch drives the adaptive preset's active state
    // (its manual_control attribute changes as lights get touched).
    const alId = this._alSwitchId || (this._config.adaptive_lighting && this._config.adaptive_lighting.switch);
    if (alId && prev.states[alId] !== next.states[alId]) return true;
    return false;
  }

  /** ---------- Non-visual state (screen readers) ---------- */

  /**
   * Accessible name for a light: friendly name plus power state (and
   * brightness when reported), so the card's most important fact — is this
   * light on? — exists non-visually. Scenes have no meaningful on/off state.
   */
  _buildLightAriaLabel(entity_id, st) {
    const friendly = st?.attributes?.friendly_name || entity_id;
    const state = st?.state;
    if (!state || state === 'unavailable' || state === 'unknown') {
      return `${friendly} (unavailable)`;
    }
    const [domain] = entity_id.split('.');
    if (domain === 'scene') return friendly;
    if (state === 'on') {
      const brightness = st.attributes?.brightness;
      if (Number.isFinite(brightness)) {
        return `${friendly}, on, ${Math.round((brightness / 255) * 100)}%`;
      }
      return `${friendly}, on`;
    }
    if (state === 'off') return `${friendly}, off`;
    return `${friendly}, ${state}`;
  }

  /**
   * Post a message to the visually-hidden polite live region. The clear +
   * delayed set lets consecutive identical messages re-announce.
   */
  _announce(message) {
    const el = this._els.announcer;
    if (!el) return;
    el.textContent = '';
    if (this._announceTimer) clearTimeout(this._announceTimer);
    this._announceTimer = setTimeout(() => {
      this._announceTimer = null;
      el.textContent = message;
    }, 30);
  }

  /** "X applied to Living Room Lamp" / "X applied to 3 lights" */
  _announceApplied(what, controlled) {
    if (controlled.length === 1) {
      const st = this._hass?.states?.[controlled[0]];
      this._announce(`${what} applied to ${st?.attributes?.friendly_name || controlled[0]}`);
    } else {
      this._announce(`${what} applied to ${controlled.length} lights`);
    }
  }

  /** ---------- Label system ---------- */
  _generateLabel(entity_id) {
    if (this._config.label_overrides[entity_id]) {
      return this._config.label_overrides[entity_id];
    }
    const st = this._hass?.states[entity_id];
    if (!st) return '?';

    const name = st.attributes.friendly_name || entity_id;

    // label_mode: 'smart' (compact abbreviation, default), 'full' /
    // 'friendly_name' (whole name), 'initials', 'entity_id', 'none'.
    const mode = this._config.label_mode || 'smart';
    if (mode === 'none') return '';
    if (mode === 'full' || mode === 'friendly_name') return name;
    if (mode === 'entity_id') return entity_id;
    if (mode === 'initials') return this._getInitials(name);

    const allNames = this._config.entities.map(e => this._hass?.states[e]?.attributes.friendly_name || e);

    // 1) trailing numbers
    const m = name.match(/(\d+)$/);
    if (m) {
      const base = name.substring(0, name.length - m[0].length).trim();
      const n = m[0];
      const similar = allNames.filter(nm => nm.startsWith(base)).length;
      if (similar > 1) {
        return this._getInitials(base) + n;
      }
    }
    // 2) directional
    const words = name.split(/\s+/);
    const dirs = ['left', 'right', 'center', 'front', 'back', 'top', 'bottom', 'north', 'south', 'east', 'west'];
    const dirWord = words.find(w => dirs.includes(w.toLowerCase()));
    if (dirWord) {
      const baseWords = words.filter(w => w !== dirWord);
      const initials = baseWords.slice(0, 2).map(w => w[0]).join('');
      return (initials + dirWord[0]).toUpperCase();
    }
    return this._getInitials(name);
  }

  _getInitials(text) {
    const stop = ['the', 'a', 'an', 'light', 'lamp', 'bulb'];
    const ws = text.split(/\s+/).filter(w => w && !stop.includes(w.toLowerCase()));
    if (ws.length === 0) return text.substring(0, 2).toUpperCase();
    if (ws.length === 1) return ws[0].substring(0, 2).toUpperCase();
    return ws.slice(0, 3).map(w => w[0]).join('').toUpperCase();
  }

  /**
   * Reposition visible labels (selected/hovered lights) to avoid overlapping
   * nearby light circles and other visible labels, and to stay within canvas bounds.
   */
  _repositionLabels() {
    const canvas = this._els?.canvas;
    if (!canvas) return;
    const canvasRect = canvas.getBoundingClientRect();
    if (canvasRect.width === 0 || canvasRect.height === 0) return;

    // Gather all light elements and their pixel centers
    const lightEls = canvas.querySelectorAll('.light');
    const lightInfos = [];
    lightEls.forEach(el => {
      const entityId = el.dataset.entity;
      const pos = this._config.positions[entityId] || { x: 50, y: 50 };
      const sizeOverride = this._config.size_overrides[entityId] || this._config.light_size;
      const size = (window.innerWidth <= 768) ? Math.min(sizeOverride, 50) : sizeOverride;
      const cx = pos.x / 100 * canvasRect.width;
      const cy = pos.y / 100 * canvasRect.height;
      const r = size / 2;
      const labelEl = el.querySelector('.light-label');
      const isVisible = el.classList.contains('selected') || el.matches(':hover');
      lightInfos.push({ entityId, el, labelEl, cx, cy, r, size, isVisible });
    });

    // Estimate label dimensions by measuring (or use a reasonable default)
    const LABEL_H = 21; // ~11px font + 8px padding + 2px border
    const GAP = 8;

    // For each visible label, pick the best position
    // First pass: collect all visible labels that need positioning
    const visibleLabels = lightInfos.filter(l => l.isVisible && l.labelEl);
    const layoutKey=JSON.stringify([canvasRect.width,canvasRect.height,lightInfos.map(l=>[l.entityId,l.cx,l.cy,l.r,l.isVisible&&l.labelEl?l.labelEl.textContent:null])]);
    if(this._labelLayoutKey===layoutKey)return;
    this._labelLayoutKey=layoutKey;

    // Only reset data-pos and offset for labels we're about to reposition.
    // Non-visible labels keep their current position so they don't jump during fade-out.
    visibleLabels.forEach(l => {
      l.labelEl.removeAttribute('data-pos');
      l.labelEl.style.removeProperty('--label-offset');
    });

    if (visibleLabels.length === 0) return;

    // Measure actual label widths from the DOM (offsetWidth includes padding + border)
    visibleLabels.forEach(l => {
      l.labelW = l.labelEl.offsetWidth || 40;
    });

    // Build the list of all light circle obstacles (all entities, not just visible)
    const circles = lightInfos.map(l => ({ cx: l.cx, cy: l.cy, r: l.r, entityId: l.entityId }));

    // For each direction, compute the label rect relative to the light center
    const getLabelRect = (light, dir) => {
      const w = light.labelW;
      const h = LABEL_H;
      switch (dir) {
        case 'below':
          return { x: light.cx - w / 2, y: light.cy + light.r + GAP, w, h };
        case 'above':
          return { x: light.cx - w / 2, y: light.cy - light.r - GAP - h, w, h };
        case 'right':
          return { x: light.cx + light.r + GAP, y: light.cy - h / 2, w, h };
        case 'left':
          return { x: light.cx - light.r - GAP - w, y: light.cy - h / 2, w, h };
      }
    };

    // Check if a rect overlaps with a circle
    const rectCircleOverlap = (rect, circle) => {
      // Find closest point on rect to circle center
      const closestX = Math.max(rect.x, Math.min(circle.cx, rect.x + rect.w));
      const closestY = Math.max(rect.y, Math.min(circle.cy, rect.y + rect.h));
      const dx = circle.cx - closestX;
      const dy = circle.cy - closestY;
      return (dx * dx + dy * dy) < (circle.r * circle.r);
    };

    // Check if two rects overlap
    const rectsOverlap = (a, b) => {
      return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
    };

    const directions = ['below', 'above', 'right', 'left'];
    const placedRects = []; // Track already-placed label rects to avoid label-label overlap

    // Score each direction for a given light, considering placed labels
    const scoreDirection = (light, dir) => {
      const rect = getLabelRect(light, dir);
      let score = 0;

      const labelCx = rect.x + rect.w / 2;
      const labelCy = rect.y + rect.h / 2;
      const distToOwn = Math.hypot(labelCx - light.cx, labelCy - light.cy);

      for (const c of circles) {
        if (c.entityId === light.entityId) continue;

        // Hard constraint: label must not appear to belong to another entity.
        // If label center is closer to a neighbor than to its own light, huge penalty.
        const distToOther = Math.hypot(labelCx - c.cx, labelCy - c.cy);
        if (distToOther < distToOwn) score += 1000;

        // Moderate penalty for overlapping another light circle
        if (rectCircleOverlap(rect, c)) score += 50;
      }

      // Penalty for overlapping already-placed labels
      for (const pr of placedRects) {
        if (rectsOverlap(rect, pr)) score += 50;
      }

      // Penalty for going outside canvas — an invisible label is worse than any ambiguity
      const clippedX = Math.max(0, -rect.x) + Math.max(0, rect.x + rect.w - canvasRect.width);
      const clippedY = Math.max(0, -rect.y) + Math.max(0, rect.y + rect.h - canvasRect.height);
      if (clippedX > rect.w * 0.3 || clippedY > rect.h * 0.3) {
        // Label is mostly hidden by canvas overflow:hidden — worst possible outcome
        score += 2000;
      } else if (clippedX > 0 || clippedY > 0) {
        score += (clippedX + clippedY) * 5;
      }

      // Prefer below > above > right/left.
      // Below/above keep horizontal centering on the light, maintaining clear association.
      // Left/right push the label far from center and easily cause ambiguity.
      if (dir === 'below') score -= 1;
      else if (dir === 'above') score -= 0.5;

      return score;
    };

    // Greedy assignment: process labels, picking best direction for each
    for (const light of visibleLabels) {
      let bestDir = 'below';
      let bestScore = Infinity;

      for (const dir of directions) {
        const s = scoreDirection(light, dir);
        if (s < bestScore) {
          bestScore = s;
          bestDir = dir;
        }
      }

      // Apply the chosen position
      if (bestDir !== 'below') {
        light.labelEl.setAttribute('data-pos', bestDir);
      }

      // Clamp label within canvas bounds via --label-offset.
      // For below/above the offset shifts horizontally; for left/right vertically.
      const finalRect = getLabelRect(light, bestDir);
      let offset = 0;
      if (bestDir === 'below' || bestDir === 'above') {
        if (finalRect.x < 0) offset = -finalRect.x;
        else if (finalRect.x + finalRect.w > canvasRect.width) offset = canvasRect.width - finalRect.x - finalRect.w;
      } else {
        if (finalRect.y < 0) offset = -finalRect.y;
        else if (finalRect.y + finalRect.h > canvasRect.height) offset = canvasRect.height - finalRect.y - finalRect.h;
      }
      if (offset !== 0) {
        light.labelEl.style.setProperty('--label-offset', `${Math.round(offset)}px`);
      } else {
        light.labelEl.style.removeProperty('--label-offset');
      }

      // Record the placed rect (adjusted for clamping)
      if (offset !== 0) {
        if (bestDir === 'below' || bestDir === 'above') {
          finalRect.x += offset;
        } else {
          finalRect.y += offset;
        }
      }
      placedRects.push(finalRect);
    }
  }

  /** ---------- Icon system (SVG via HA components) ---------- */
  _getEntityIconData(entity_id) {
    const st = this._hass?.states[entity_id];
    if (!st) {
      if (entity_id.startsWith('scene.')) return { type: 'mdi', value: 'mdi:palette' };
      return { type: 'mdi', value: 'mdi:lightbulb' };
    }
    // Groups get a group icon by default so they read as "fans out" before
    // they are tapped; an explicit icon on the entity still wins.
    const fallback = entity_id.startsWith('scene.') ? 'mdi:palette'
      : (entity_id.startsWith('light.') && this._groupMembersOf(entity_id).length > 0) ? 'mdi:lightbulb-group'
      : 'mdi:lightbulb';
    const icon = st.attributes.icon || fallback;
    if (this._config.icon_style === 'emoji') {
      // Fallback only; discouraged in this upgrade
      return { type: 'emoji', value: '💡' };
    }
    if (icon.startsWith('mdi:')) return { type: 'mdi', value: icon };
    // HA sometimes sets arbitrary icon strings; attempt to feed into ha-icon anyway
    return { type: 'mdi', value: icon };
  }

  _getIconTransform(entity_id) {
    const rotation = this._config.icon_rotation_overrides[entity_id] !== undefined
      ? this._config.icon_rotation_overrides[entity_id]
      : this._config.icon_rotation;
    const mirror = this._config.icon_mirror_overrides[entity_id] !== undefined
      ? this._config.icon_mirror_overrides[entity_id]
      : this._config.icon_mirror;
    const parts = [];
    if (rotation) parts.push(`rotate(${rotation}deg)`);
    if (mirror === 'horizontal') parts.push('scaleX(-1)');
    else if (mirror === 'vertical') parts.push('scaleY(-1)');
    else if (mirror === 'both') parts.push('scale(-1,-1)');
    return parts.length ? parts.join(' ') : '';
  }

  _renderIcon(iconData) {
    if (iconData.type === 'mdi') {
      return `<ha-icon class="light-icon light-icon-mdi" data-icon="${this._escapeHtml(iconData.value)}" icon="${this._escapeHtml(iconData.value)}"></ha-icon>`;
    }
    if (iconData.type === 'emoji') {
      return `<div class="light-icon light-icon-emoji">${iconData.value}</div>`;
    }
    return `<ha-icon class="light-icon light-icon-mdi" data-icon="mdi:lightbulb" icon="mdi:lightbulb"></ha-icon>`;
  }

  _scheduleIconRefresh(attempt, delay) {
    if (this._iconRefreshHandle) {
      clearTimeout(this._iconRefreshHandle);
    }
    this._iconRefreshHandle = setTimeout(() => {
      this._iconRefreshHandle = null;
      this._refreshEntityIcons(attempt);
    }, delay);
  }

  _refreshEntityIcons(attempt = 0) {
    if (!this.shadowRoot) return;
    const icons = this.shadowRoot.querySelectorAll('ha-icon[data-icon]');
    if (!icons.length) return;

    const applyIcons = () => {
      icons.forEach(iconEl => {
        const iconName = iconEl.getAttribute('data-icon');
        if (!iconName) return;
        if (iconEl.icon !== iconName) {
          iconEl.icon = iconName;
        }
        if (iconEl.getAttribute('icon') !== iconName) {
          iconEl.setAttribute('icon', iconName);
        }
        if (this._hass && iconEl.hass !== this._hass) {
          iconEl.hass = this._hass;
        }
      });
    };

    const ensureDefined = () => {
      applyIcons();
      const unresolved = Array.from(icons).some(iconEl => {
        if (!iconEl.shadowRoot) return true;
        return !iconEl.shadowRoot.querySelector('ha-svg-icon, svg');
      });
      if (unresolved && attempt < 8) {
        this._scheduleIconRefresh(attempt + 1, 250 * (attempt + 1));
        if (!this._iconRehydrateHandle) {
          this._iconRehydrateHandle = setTimeout(() => {
            this._iconRehydrateHandle = null;
            this._forceIconRerender();
          }, 120);
        }
      } else if (!unresolved && this._iconRehydrateHandle) {
        clearTimeout(this._iconRehydrateHandle);
        this._iconRehydrateHandle = null;
      }
    };

    if (typeof customElements === 'undefined') {
      ensureDefined();
      return;
    }

    if (customElements.get('ha-icon')) {
      ensureDefined();
    } else if (attempt < 8) {
      customElements.whenDefined('ha-icon').then(() => this._refreshEntityIcons(attempt + 1));
    }
  }

  _forceIconRerender() {
    if (!this.shadowRoot) return;
    const lights = this.shadowRoot.querySelectorAll('.light');
    if (!lights.length) return;

    lights.forEach(light => {
      const existing = light.querySelector('ha-icon[data-icon]');
      if (!existing) return;
      const iconName = existing.getAttribute('data-icon');
      if (!iconName) return;
      const replacement = document.createElement('ha-icon');
      replacement.className = existing.className;
      replacement.setAttribute('data-icon', iconName);
      replacement.setAttribute('icon', iconName);
      if (this._hass) {
        replacement.hass = this._hass;
      }
      light.replaceChild(replacement, existing);
    });

    const raf = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame
      : (cb) => setTimeout(cb, 16);
    raf(() => this._refreshEntityIcons(7));
  }

  _toggleEntity(entity) {
    if (!this._hass) return;
    const stateObj = this._hass.states?.[entity];
    if (!stateObj) return;
    const [domain] = entity.split('.');

    if (domain === 'binary_sensor') return;
    // Don't fire toggles against unavailable entities; HA logs a warning and
    // nothing changes anyway.
    if (!this._isEntityAvailable(entity)) return;

    const safe=this._safeSelectionOperands([entity]);
    if(safe.length!==1||safe[0]!==entity){if(safe.length)this._toggleSelection(safe);else this._announce('Group excluded or its membership cannot be verified');return;}
    const friendly = stateObj.attributes?.friendly_name || entity;
    this._captureUndo('toggle', [entity]);
    if (domain === 'scene') {
      this._svc('scene', 'turn_on', { entity_id: entity })
        .catch(err => console.warn(`[spatial-light-card] scene.turn_on ${entity} failed:`, err));
      this._announce(`Activating ${friendly}`);
      return;
    }

    if (domain !== 'light' && domain !== 'switch' && domain !== 'input_boolean') return;
    const service = stateObj.state === 'on' ? 'turn_off' : 'turn_on';
    this._svc(domain, service, { entity_id: entity })
      .catch(err => console.warn(`[spatial-light-card] ${domain}.${service} ${entity} failed:`, err));
    this._announce(`Turning ${service === 'turn_on' ? 'on' : 'off'} ${friendly}`);
  }

  _isSelectableEntity(entity) {
    const [domain] = entity.split('.');
    return domain !== 'binary_sensor';
  }

  /** ---------- Group entities on the canvas ----------
   * A selected group is the operand (one call fans out to every member, on
   * the canvas or not). For display, its on-canvas members are shown as
   * selected "via group" so the scope is visible; they are not part of
   * `_selectedLights`, so nothing is applied twice. */
  _groupMembersOf(id) {
    const attr = this._hass?.states?.[id]?.attributes?.entity_id;   // HA light groups, scenes
    if (Array.isArray(attr)) return attr;
    const z2m = this._zigbeeGroups?.get(id);                        // Zigbee2MQTT groups
    return z2m ? [...z2m] : [];
  }

  _isGroupShaped(id) {
    return !!this._config.group_diamond && id.startsWith('light.') && this._groupMembersOf(id).length > 0;
  }

  /** All (transitive) members of a group; empty for a plain entity. */
  _expandGroupMembers(id, depth = 0, seen = new Set()) {
    const out = new Set();
    if (depth > 3) return out;
    for (const m of this._groupMembersOf(id)) {
      if (m === id || seen.has(m)) continue;
      seen.add(m); out.add(m);
      this._expandGroupMembers(m, depth + 1, seen).forEach(x => out.add(x));
    }
    return out;
  }

  /** Selection as displayed: explicit selection plus on-canvas members of selected groups. */
  _displaySelection() {
    const explicit = this._selectedLights;
    const viaGroup = new Set();
    const groups = new Set();
    if (this._config.highlight_group_members) {
      const onCanvas = new Set(this._config.entities || []);
      for (const id of explicit) {
        const members = this._expandGroupMembers(id);
        if (members.size === 0) continue;
        groups.add(id);
        for (const m of members) if (onCanvas.has(m) && !explicit.has(m)) viaGroup.add(m);
      }
    }
    return { viaGroup, groups };
  }

  /**
   * The selection after a tap on `entity`. A modifier-tap on a member that is
   * only selected through a group "excludes" it: the group is replaced by its
   * on-canvas members minus that one.
   */
  _selectionAfterTap(entity, additive) {
    const next = new Set(this._selectedLights);
    if (!additive) { next.clear(); next.add(entity); return next; }
    // Excluding a light that a selected group covers: replace each covering
    // group by its on-canvas members minus that light. This applies whether
    // the light is shown "via group" or was also selected explicitly (e.g. a
    // marquee caught the group and its members) — otherwise the group would
    // keep covering it and the tap would appear to do nothing.
    const coveringGroup = [...next].some(id => id !== entity && this._expandGroupMembers(id).has(entity));
    if (next.has(entity) && !coveringGroup) { next.delete(entity); return next; }
    if (coveringGroup) {
      const onCanvas = new Set(this._config.entities || []);
      for (const id of [...next]) {
        const members = this._expandGroupMembers(id);
        if (!members.has(entity)) continue;
        next.delete(id);
        for (const m of members) if (onCanvas.has(m) && m !== entity) next.add(m);
      }
      next.delete(entity);
      return next;
    }
    next.add(entity);
    return next;
  }

  // Whether a plain tap on this entity toggles it (instead of selecting it),
  // per `switch_single_tap` / `light_single_tap`.
  _togglesOnSingleTap(entity) {
    const [domain] = entity.split('.');
    if (domain === 'light') return !!this._config.light_single_tap;
    if (domain === 'switch' || domain === 'input_boolean' || domain === 'scene') return !!this._config.switch_single_tap;
    return false;
  }

  // Toggle a group of entities to a single target on/off state, batched per
  // domain. If any entity in the group is currently off, the target is "on";
  // if all are on, the target is "off". Scenes are always activated since
  // they have no off-state. Unavailable entities are skipped.
  _toggleSelection(entities) {
    if (!this._hass || !Array.isArray(entities) || entities.length === 0) return;
    const candidates = this._safeSelectionOperands(entities).filter(id => {
      const [d] = id.split('.');
      if (d === 'binary_sensor') return false;
      return this._isEntityAvailable(id);
    });
    if (candidates.length === 0) return;

    // Decide target state from the toggleable subset (lights, switches,
    // input_booleans). Scenes don't contribute — they always fire turn_on.
    const stateContributors = candidates.filter(id => {
      const [d] = id.split('.');
      return d === 'light' || d === 'switch' || d === 'input_boolean';
    });
    const anyOff = stateContributors.some(id => this._hass.states?.[id]?.state !== 'on');
    const targetOn = stateContributors.length === 0 ? true : anyOff;
    const service = targetOn ? 'turn_on' : 'turn_off';
    this._captureUndo('toggle', candidates);

    // Batch by domain — `light.turn_on { entity_id: [...] }` lets the platform
    // sync bulbs, and we still want one call per domain at most.
    const byDomain = {};
    for (const id of candidates) {
      const [d] = id.split('.');
      const svc = (d === 'scene') ? 'turn_on' : service;
      const key = `${d}.${svc}`;
      (byDomain[key] = byDomain[key] || []).push(id);
    }
    for (const key of Object.keys(byDomain)) {
      const [d, svc] = key.split('.');
      let entityId = byDomain[key];
      // For the light domain, cover as much of the set as possible with Z2M
      // group entities (each emits a single Zigbee groupcast) and send the
      // leftovers as one batched call.
      if (d === 'light') {
        const plan = this._planGroupedDispatch(entityId, null);
        for (const groupId of plan.groups) {
          this._svc(d, svc, { entity_id: groupId })
            .catch(err => console.warn(`[spatial-light-card] ${d}.${svc} (group) failed:`, err));
        }
        if (plan.groups.length > 0) {
          entityId = plan.uncovered.filter(id => id.startsWith('light.'));
          if (entityId.length === 0) continue;
        }
      }
      this._svc(d, svc, { entity_id: entityId })
        .catch(err => console.warn(`[spatial-light-card] ${d}.${svc} bulk failed:`, err));
    }
    if (candidates.length === 1) {
      const st = this._hass.states?.[candidates[0]];
      const friendly = st?.attributes?.friendly_name || candidates[0];
      this._announce(`Turning ${targetOn ? 'on' : 'off'} ${friendly}`);
    } else {
      this._announce(`Turning ${targetOn ? 'on' : 'off'} ${candidates.length} lights`);
    }
  }

  /**
   * True when this card instance is the editor's live preview (rendered
   * inside HA's edit-card dialog). Walks the ancestor chain across shadow
   * boundaries; on the live dashboard this returns false, which is what
   * keeps edit-mode broadcasts from ever affecting real cards.
   */
  _isInsideEditorPreview() {
    let node = this;
    let hops = 0;
    while (node && hops < 50) {
      const name = node.nodeName;
      if (name === 'HUI-CARD-PREVIEW' || name === 'HUI-DIALOG-EDIT-CARD') return true;
      node = node.parentNode || (node.getRootNode ? node.getRootNode().host : null) || null;
      hops += 1;
    }
    return false;
  }

  _openMoreInfo(entity) {
    this._moreInfoOpen = true;
    this._syncOverlayState();
    this.dispatchEvent(new CustomEvent('hass-more-info', {
      detail: { entityId: entity },
      bubbles: true,
      composed: true,
    }));
  }

  /** ---------- Action handler for canvas elements ---------- */
  _handleAction(actionConfig, elementConfig) {
    if (!actionConfig || actionConfig.action === 'none') return;
    switch (actionConfig.action) {
      case 'navigate':
        if (actionConfig.navigation_path) {
          window.history.pushState(null, '', actionConfig.navigation_path);
          window.dispatchEvent(new Event('location-changed'));
        }
        break;
      case 'url':
        if (actionConfig.url_path) {
          window.open(actionConfig.url_path, '_blank', 'noopener');
        }
        break;
      case 'more-info': {
        const entity = actionConfig.entity || elementConfig?.entity;
        if (entity) this._openMoreInfo(entity);
        break;
      }
      case 'call-service': {
        const svc = actionConfig.service;
        if (svc && this._hass) {
          const [domain, service] = svc.split('.', 2);
          if (domain && service) {
            this._captureUndo('element', null);
            this._svc(domain, service, actionConfig.service_data || actionConfig.data || {});
          }
        }
        break;
      }
      case 'toggle': {
        const entity = actionConfig.entity || elementConfig?.entity;
        if (entity) this._toggleEntity(entity);
        break;
      }
      case 'fire-dom-event':
        this.dispatchEvent(new CustomEvent('ll-custom', {
          detail: actionConfig,
          bubbles: true,
          composed: true,
        }));
        break;
    }
  }

  /** ---------- Auto-layout / rearrange ---------- */
  _initializePositions() {
    const unpos = this._config.entities.filter(e => !this._config.positions[e]);
    if (unpos.length === 0) return;

    const cols = Math.ceil(Math.sqrt(unpos.length * 1.5));
    const rows = Math.ceil(unpos.length / cols);
    const spacing = 100 / (cols + 1);

    unpos.forEach((entity, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      this._config.positions[entity] = {
        x: spacing * (col + 1),
        y: (100 / (rows + 1)) * (row + 1),
      };
    });
  }

  _rearrangeAllLights() {
    // Cancel any active interactions first
    this._cancelActiveInteractions();

    const entities = this._config.entities;
    const cols = Math.ceil(Math.sqrt(entities.length * 1.5));
    const rows = Math.ceil(entities.length / cols);
    const spacing = 100 / (cols + 1);

    const previousPositions = this._clonePositions();
    const newPositions = {};
    entities.forEach((entity, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const pos = {
        x: spacing * (col + 1),
        y: (100 / (rows + 1)) * (row + 1),
      };
      newPositions[entity] = pos;
    });

    this._config.positions = newPositions;
    this._saveHistory(previousPositions);
    this._saveHistory(newPositions);
    this._smoothApplyPositions();
    this.updateLights();
  }

  _smoothApplyPositions() {
    // Smoothly transition existing DOM nodes instead of full re-render
    const lights = this.shadowRoot.querySelectorAll('.light');
    lights.forEach(light => {
      const entity = light.dataset.entity;
      const pos = this._config.positions[entity];
      if (pos) {
        light.style.transition = 'left 200ms ease, top 200ms ease';
        light.style.left = `${pos.x}%`;
        light.style.top = `${pos.y}%`;
        // Remove transition after complete to avoid future lag
        setTimeout(() => {
          if (light) light.style.transition = '';
        }, 250);
      }
    });
    // Controls may rely on selection state; keep as-is.
  }

  /** ---------- History ---------- */
  _saveHistory(snapshot = null) {
    const snapshotPositions = this._clonePositions(snapshot || this._config.positions);
    const last = this._history[this._historyIndex];
    if (last && JSON.stringify(last) === JSON.stringify(snapshotPositions)) return;

    this._history = this._history.slice(0, this._historyIndex + 1);
    this._history.push(snapshotPositions);
    if (this._history.length > 50) {
      this._history.shift();
      this._historyIndex = this._history.length - 1;
    } else {
      this._historyIndex++;
    }
  }
  _undo() {
    if (this._historyIndex > 0) {
      this._historyIndex--;
      this._config.positions = this._clonePositions(this._history[this._historyIndex]);
      this._smoothApplyPositions();
    }
  }
  _redo() {
    if (this._historyIndex < this._history.length - 1) {
      this._historyIndex++;
      this._config.positions = this._clonePositions(this._history[this._historyIndex]);
      this._smoothApplyPositions();
    }
  }

  /** ---------- Undo / redo for light-state changes ----------
   * Two kinds of step share one history:
   *  - card steps: every write the card makes first calls
   *    `_captureUndo(kind, targets)`, which snapshots the targeted entities
   *    (expanded through group membership — HA groups/scenes expose
   *    `entity_id`, Zigbee2MQTT groups come from `_zigbeeGroups`) as the
   *    step's `before`; the write itself goes through `_svc`, which records
   *    the call for redo. Discrete actions are always separate steps; only a
   *    continuous gesture (live wheel drag, repeated slider commits on the
   *    same targets) extends the open step.
   *  - external steps (`undo_external`): `_trackExternalChanges` watches every
   *    hass update; a change to a pool entity that is not the card's own doing
   *    (`_expectedChanges`: entity → deadline after a card call) and exceeds
   *    the drift thresholds becomes, or joins (within EXTERNAL_GROUP_MS), an
   *    external step with before/after snapshots.
   * Undo restores every entity in the step's `before` unconditionally, with
   * the bulb's native colour attribute for its recorded colour mode — it never
   * waits for or reasons about state propagation, which lags for groups.
   * Small differences within the card's colour tolerance are not changes.
   * Redo replays a card step's recorded calls, or re-applies an external
   * step's `after`. Groups are restored through their members. A new step
   * clears redo. History is session-local and clears after UNDO_MAX_IDLE_MS.
   */
  static get UNDO_MAX_STEPS() { return 20; }
  static get UNDO_MAX_IDLE_MS() { return 30 * 60 * 1000; }
  static get UNDO_COALESCE_MS() { return 1000; }
  static get UNDO_EXPECT_MS() { return 15 * 1000; }
  static get UNDO_EXTERNAL_GROUP_MS() { return 2000; }
  static get UNDO_HINT_KEY() { return 'spatial-lights-card:undo-hint-seen'; }

  _groupMembers(id) { return this._groupMembersOf(id); }

  /** Targets plus, recursively, the members of any group among them. No targets → everything the card can reach. */
  _expandUndoTargets(targets) {
    const states = this._hass?.states || {};
    const ids = new Set();
    const visit = (id, depth) => {
      if (!id || ids.has(id) || depth > 3 || !states[id]) return;
      ids.add(id);
      this._groupMembers(id).forEach(m => visit(m, depth + 1));
    };
    const roots = (Array.isArray(targets) && targets.length)
      ? targets
      : [...(this._config.entities || []), this._config.default_entity];
    roots.forEach(id => visit(id, 0));
    return [...ids];
  }

  _isUndoableDomain(id) {
    const [domain] = id.split('.');
    return domain === 'light' || domain === 'switch' || domain === 'input_boolean';
  }

  /**
   * Entities whose state is derived from other entities: groups, and the
   * default entity (normally a group). Their changes are never tracked as
   * external — the members' changes are — otherwise recolouring two lights
   * shifts the group's averaged state, that shift is recorded as "external",
   * and the next undo would push the group's old average onto every member.
   */
  _isDerivedEntity(id) {
    return id === this._config.default_entity || this._groupMembers(id).length > 0;
  }

  /** Pool groups that contain any of `ids` (their derived state will move too). */
  _groupsContaining(ids) {
    const set = new Set(ids);
    const out = [];
    for (const g of this._expandUndoTargets(null)) {
      if (set.has(g) || !this._isDerivedEntity(g)) continue;
      if (this._groupMembers(g).some(m => set.has(m))) out.push(g);
    }
    return out;
  }

  /** The state that matters for restoring a light: on/off, brightness, the native colour of its colour mode, effect. */
  _snapshotEntityState(id) {
    const st = this._hass?.states?.[id];
    if (!st) return null;
    const a = st.attributes || {};
    const num = v => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);
    const arr = v => (Array.isArray(v) ? v.map(Number) : null);
    const effect = a.effect && !/^(none|off)$/i.test(String(a.effect)) ? String(a.effect) : null;
    return {
      state: st.state,
      brightness: num(a.brightness),
      color_mode: a.color_mode || null,
      rgb_color: arr(a.rgb_color),
      hs_color: arr(a.hs_color),
      xy_color: arr(a.xy_color),
      rgbw_color: arr(a.rgbw_color),
      rgbww_color: arr(a.rgbww_color),
      color_temp_kelvin: num(a.color_temp_kelvin),
      effect,
      group: this._groupMembers(id).length > 0,
    };
  }

  _snapshotEntities(ids, into = {}) {
    for (const id of ids) {
      if (id in into || !this._isUndoableDomain(id) || !this._isEntityAvailable(id)) continue;
      const st = this._snapshotEntityState(id);
      if (st) into[id] = st;
    }
    return into;
  }

  /**
   * Equal for undo purposes. `loose` widens the thresholds so gradual drift
   * (adaptive lighting, integrations that round colours) is not a change.
   */
  _sameEntityState(x, y, loose = false) {
    if (!x || !y) return false;
    if (x.state !== y.state) return false;
    if (x.state !== 'on') return true;
    const near = (p, q, tol) => (p == null || q == null) ? (p == null && q == null) : Math.abs(p - q) <= tol;
    if (!near(x.brightness, y.brightness, loose ? 26 : 4)) return false;
    if ((x.effect || null) !== (y.effect || null)) return false;
    const xTemp = x.color_mode === 'color_temp', yTemp = y.color_mode === 'color_temp';
    if (xTemp || yTemp) {
      return xTemp === yTemp && near(x.color_temp_kelvin, y.color_temp_kelvin, loose ? 250 : SpatialLightColorCard.TEMP_TOLERANCE);
    }
    if (x.rgb_color && y.rgb_color) {
      return this._rgbDistance(x.rgb_color, y.rgb_color) < (loose ? 2 : 1) * SpatialLightColorCard.COLOR_TOLERANCE;
    }
    return !x.rgb_color === !y.rgb_color;
  }

  /** Service payload that reproduces a snapshot (HA-scene style: the native attribute of the recorded colour mode). */
  _restorePayload(id, want) {
    const [domain] = id.split('.');
    const service = want.state === 'on' ? 'turn_on' : 'turn_off';
    const data = {};
    if (domain === 'light' && service === 'turn_on') {
      if (want.brightness != null) data.brightness = Math.round(want.brightness);
      if (want.effect) data.effect = want.effect;
      switch (want.color_mode) {
        case 'color_temp': if (want.color_temp_kelvin != null) data.color_temp_kelvin = Math.round(want.color_temp_kelvin); break;
        case 'hs': if (want.hs_color) data.hs_color = want.hs_color; else if (want.rgb_color) data.rgb_color = want.rgb_color; break;
        case 'xy': if (want.xy_color) data.xy_color = want.xy_color; else if (want.rgb_color) data.rgb_color = want.rgb_color; break;
        case 'rgbw': if (want.rgbw_color) data.rgbw_color = want.rgbw_color; else if (want.rgb_color) data.rgb_color = want.rgb_color; break;
        case 'rgbww': if (want.rgbww_color) data.rgbww_color = want.rgbww_color; else if (want.rgb_color) data.rgb_color = want.rgb_color; break;
        case 'rgb': if (want.rgb_color) data.rgb_color = want.rgb_color; break;
        case 'white': if (want.brightness != null) { data.white = Math.round(want.brightness); delete data.brightness; } break;
        default: break; // brightness / onoff / unknown: on + brightness is all there is
      }
    }
    return { domain, service, data };
  }

  _pruneHistory(now = Date.now()) {
    if (this._historyLastActivity && now - this._historyLastActivity > SpatialLightColorCard.UNDO_MAX_IDLE_MS) {
      this._lightUndoStack.length = 0;
      this._lightRedoStack.length = 0;
      this._openUndoStep = null;
    }
  }

  /**
   * Mark entities whose next state changes are the card's own doing. `wants`
   * (id → partial state) lets a report that arrives after the time window
   * still be recognised as ours when it matches what we asked for — slow
   * bulbs and big groups can take well over ten seconds to report back.
   */
  _expectChanges(ids, now = Date.now(), wants = null) {
    const until = now + SpatialLightColorCard.UNDO_EXPECT_MS;
    for (const id of ids) {
      const want = wants ? (wants[id] || wants['*'] || null) : null;
      this._expectedChanges.set(id, { until, want: want || this._expectedChanges.get(id)?.want || null });
    }
    for (const g of this._groupsContaining(ids)) this._expectedChanges.set(g, { until, want: null });
  }

  /** The end state a light service call asks for (null when unknowable, e.g. toggle). */
  _wantFromCall(service, data) {
    if (service === 'turn_off') return { state: 'off' };
    if (service !== 'turn_on') return null;
    const d = data || {};
    const want = { state: 'on' };
    if (d.brightness != null) want.brightness = Number(d.brightness);
    else if (d.brightness_pct != null) want.brightness = Math.round(Number(d.brightness_pct) * 2.55);
    if (d.white != null) want.brightness = Number(d.white);
    if (d.rgb_color) want.rgb_color = d.rgb_color.map(Number);
    if (d.hs_color) want.hs_color = d.hs_color.map(Number);
    if (d.xy_color) want.xy_color = d.xy_color.map(Number);
    if (d.rgbw_color) want.rgbw_color = d.rgbw_color.map(Number);
    if (d.rgbww_color) want.rgbww_color = d.rgbww_color.map(Number);
    if (d.color_temp_kelvin != null) want.color_temp_kelvin = Number(d.color_temp_kelvin);
    if (d.effect) want.effect = String(d.effect);
    return want;
  }

  /** Does a reported state agree with what we asked for, on the fields we asked about (within tolerance)? */
  _matchesWant(snap, want) {
    if (!snap || !want) return false;
    if (want.state && snap.state !== want.state) return false;
    if (snap.state !== 'on') return true;
    const near = (p, q, tol) => p != null && q != null && Math.abs(p - q) <= tol;
    if (want.brightness != null && !near(snap.brightness, want.brightness, 4)) return false;
    if (want.effect && (snap.effect || null) !== want.effect) return false;
    if (want.color_temp_kelvin != null && !near(snap.color_temp_kelvin, want.color_temp_kelvin, SpatialLightColorCard.TEMP_TOLERANCE)) return false;
    if (want.rgb_color && !(snap.rgb_color && this._rgbDistance(snap.rgb_color, want.rgb_color) < SpatialLightColorCard.COLOR_TOLERANCE)) return false;
    if (want.rgbw_color && !(snap.rgb_color && this._rgbDistance(snap.rgb_color, want.rgbw_color.slice(0, 3)) < SpatialLightColorCard.COLOR_TOLERANCE)) return false;
    if (want.rgbww_color && !(snap.rgb_color && this._rgbDistance(snap.rgb_color, want.rgbww_color.slice(0, 3)) < SpatialLightColorCard.COLOR_TOLERANCE)) return false;
    if (want.hs_color && snap.hs_color && !(near(snap.hs_color[0], want.hs_color[0], 8) && near(snap.hs_color[1], want.hs_color[1], 8))) return false;
    if (want.xy_color && snap.xy_color && !(near(snap.xy_color[0], want.xy_color[0], 0.02) && near(snap.xy_color[1], want.xy_color[1], 0.02))) return false;
    return true;
  }

  _isOwnChange(id, after, now) {
    const e = this._expectedChanges.get(id);
    if (!e) return false;
    if (now <= e.until) return true;
    // Past the window: still ours if the report lands on what we asked for.
    return !!(e.want && this._matchesWant(after, e.want));
  }

  _pushHistoryStep(step) {
    // A fresh card action invalidates redo; an external change does not —
    // automation noise must not break the user's own undo/redo chain.
    if (step.source !== 'external') this._lightRedoStack.length = 0;
    this._lightUndoStack.push(step);
    while (this._lightUndoStack.length > SpatialLightColorCard.UNDO_MAX_STEPS) this._lightUndoStack.shift();
    this._updateHistoryButtons();
  }

  /**
   * Called before every write the card makes. `live` marks a call from a
   * continuous gesture (mid-drag wheel colour) that must join the open step.
   */
  _captureUndo(kind, targets, { live = false } = {}) {
    if (!this._config.undo || !this._hass) return;
    const now = Date.now();
    this._pruneHistory(now);
    this._historyLastActivity = now;
    const scope = this._expandUndoTargets(targets);
    this._expectChanges(scope, now);
    const targetsKey = JSON.stringify([...scope].sort());
    const last = this._lightUndoStack[this._lightUndoStack.length - 1];
    // Slider nudges on the same targets, or calls belonging to a wheel drag
    // that already opened the step, extend it; a new drag never joins a
    // preceding discrete tap.
    const continuous = kind === 'brightness' || kind === 'temperature' || !!(last && last.live);
    if (last && last.source === 'card' && !last.closed && last.kind === kind && last.targetsKey === targetsKey
        && continuous && now - last.touched <= SpatialLightColorCard.UNDO_COALESCE_MS) {
      last.touched = now;
      if (live) last.live = true; else if (last.live) last.closed = true;   // the drag's final commit ends the gesture
      this._openUndoStep = last;
      return;
    }
    const before = this._snapshotEntities(scope);
    if (Object.keys(before).length === 0) { this._openUndoStep = null; return; }
    const step = { source: 'card', kind, at: now, touched: now, before, after: null, calls: [], targetsKey, live, closed: false };
    this._openUndoStep = step;
    this._pushHistoryStep(step);
  }

  /** Service call that is recorded on the open undo step (for redo). */
  _svc(domain, service, data) {
    const step = this._openUndoStep;
    if (step && Date.now() - step.touched <= SpatialLightColorCard.UNDO_COALESCE_MS + 500) {
      step.calls.push({ domain, service, data: JSON.parse(JSON.stringify(data || {})) });
    }
    if (this._config.undo && data && data.entity_id) {
      const want = this._wantFromCall(service, data);
      this._expectChanges(this._expandUndoTargets([].concat(data.entity_id)), Date.now(), { '*': want });
    }
    return this._hass.callService(domain, service, data);
  }

  /**
   * Record changes made outside the card as undoable steps. Runs on every
   * hass update; cheap because HA state objects are immutable (`===` per id).
   */
  _trackExternalChanges(prev, next) {
    if (!this._config.undo || !this._config.undo_external || !prev?.states || !next?.states) return;
    const now = Date.now();
    let step = null;
    for (const id of this._expandUndoTargets(null)) {
      const p = prev.states[id], n = next.states[id];
      if (p === n || !p || !n || !this._isUndoableDomain(id) || this._isDerivedEntity(id)) continue;
      if (n.state === 'unavailable' || n.state === 'unknown' || p.state === 'unavailable' || p.state === 'unknown') continue;
      const before = this._snapshotFromStateObj(id, p), after = this._snapshotFromStateObj(id, n);
      if (this._isOwnChange(id, after, now)) continue;      // our own change arriving, however late
      if (this._sameEntityState(before, after, true)) continue;  // drift, not a change
      if (!step) {
        const last = this._lightUndoStack[this._lightUndoStack.length - 1];
        if (last && last.source === 'external' && now - last.touched <= SpatialLightColorCard.UNDO_EXTERNAL_GROUP_MS) step = last;
        else { step = { source: 'external', kind: 'external', at: now, touched: now, before: {}, after: {}, calls: [], targetsKey: '', live: false, closed: true }; this._pushHistoryStep(step); }
      }
      step.touched = now;
      if (!(id in step.before)) step.before[id] = before;
      step.after[id] = after;
    }
    if (step) { this._historyLastActivity = now; this._updateHistoryButtons(); }
  }

  _snapshotFromStateObj(id, st) {
    const saved = this._hass;
    // Reuse the snapshot logic against an arbitrary state object.
    this._hass = { states: { [id]: st } };
    try { return Object.assign(this._snapshotEntityState(id), { group: this._groupMembersFrom(saved, id).length > 0 }); }
    finally { this._hass = saved; }
  }

  _groupMembersFrom(hass, id) {
    const attr = hass?.states?.[id]?.attributes?.entity_id;
    if (Array.isArray(attr)) return attr;
    const z2m = this._zigbeeGroups?.get(id);
    return z2m ? [...z2m] : [];
  }

  /** Build batched restore calls that put `snap` back for every entity in it. */
  _restoreCalls(snap, step) {
    const ids = Object.keys(snap);
    const idSet = new Set(ids);
    const settled = Date.now() - step.touched > SpatialLightColorCard.UNDO_EXPECT_MS;
    const calls = new Map();
    let count = 0;
    for (const id of ids) {
      const want = snap[id];
      if (want.group && this._groupMembers(id).some(m => idSet.has(m))) continue; // members carry it
      if (!this._isEntityAvailable(id)) continue;
      // Once propagation is surely over, skip lights already in the wanted state.
      if (settled && this._sameEntityState(this._snapshotEntityState(id), want)) continue;
      const { domain, service, data } = this._restorePayload(id, want);
      const key = `${domain}.${service}|${JSON.stringify(data)}`;
      if (!calls.has(key)) calls.set(key, { domain, service, data, ids: [] });
      calls.get(key).ids.push(id);
      count++;
    }
    // Cover each same-payload light batch with Zigbee2MQTT groups where a
    // group's members all need that payload: one groupcast instead of N
    // unicasts (same planner the live controls use).
    const out = [];
    const groupIds = [];
    for (const call of calls.values()) {
      if (call.domain !== 'light' || call.ids.length < 2) { out.push(call); continue; }
      const d = call.data;
      const capability = d.effect ? 'effect'
        : (d.rgb_color || d.hs_color || d.xy_color || d.rgbw_color || d.rgbww_color) ? 'rgb'
        : d.color_temp_kelvin != null ? 'color_temp'
        : d.brightness != null ? 'brightness' : null;
      const plan = this._planGroupedDispatch(call.ids, capability, d.effect);
      for (const groupId of plan.groups) {
        out.push({ domain: 'light', service: call.service, data: d, ids: [groupId] });
        groupIds.push(groupId);
      }
      if (plan.uncovered.length) out.push({ domain: 'light', service: call.service, data: d, ids: plan.uncovered });
    }
    return { calls: out, count, ids: [...ids, ...groupIds] };
  }

  _undoLightState() {
    if (!this._hass) return;
    this._pruneHistory();
    const step = this._lightUndoStack.pop();
    if (!step) { this._updateHistoryButtons(); return; }
    const now = Date.now();
    this._historyLastActivity = now;
    this._openUndoStep = null;
    const { calls, count, ids } = this._restoreCalls(step.before, step);
    this._expectChanges(ids, now, step.before);
    this._lightRedoStack.push(step);
    this._updateHistoryButtons();
    const promises = calls.map(({ domain, service, data, ids: entityIds }) =>
      this._hass.callService(domain, service, Object.assign({ entity_id: entityIds }, data)));
    this._finishHistoryStep('Undo', step, promises, this._lightRedoStack, this._lightUndoStack, count);
  }

  _redoLightState() {
    if (!this._hass) return;
    this._pruneHistory();
    const step = this._lightRedoStack.pop();
    if (!step) { this._updateHistoryButtons(); return; }
    const now = Date.now();
    this._historyLastActivity = now;
    this._openUndoStep = null;
    let promises, count;
    if (step.source === 'external') {
      const r = this._restoreCalls(step.after, step);
      this._expectChanges(r.ids, now, step.after);
      promises = r.calls.map(({ domain, service, data, ids: entityIds }) =>
        this._hass.callService(domain, service, Object.assign({ entity_id: entityIds }, data)));
      count = r.count;
    } else {
      // Replay the recorded calls, keeping only the last call per target set so
      // a live drag doesn't re-emit every intermediate colour.
      const dedup = new Map();
      for (const c of step.calls) {
        const key = `${c.domain}.${c.service}|${JSON.stringify(c.data.entity_id)}`;
        dedup.delete(key);
        dedup.set(key, c);
      }
      this._expectChanges(Object.keys(step.before), now);
      for (const c of dedup.values()) {
        if (c.data && c.data.entity_id) this._expectChanges(this._expandUndoTargets([].concat(c.data.entity_id)), now, { '*': this._wantFromCall(c.service, c.data) });
      }
      promises = [...dedup.values()].map(c => this._hass.callService(c.domain, c.service, c.data));
      count = Object.keys(step.before).filter(id => !step.before[id].group).length;
    }
    this._lightUndoStack.push(step);
    this._updateHistoryButtons();
    this._finishHistoryStep('Redo', step, promises, this._lightUndoStack, this._lightRedoStack, count);
  }

  _finishHistoryStep(verb, step, promises, movedTo, cameFrom, count) {
    if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(10);
    if (promises.length === 0) { this._announce(`${verb}: nothing to restore`); return; }
    Promise.allSettled(promises).then(results => {
      const failed = results.filter(r => r.status === 'rejected');
      if (failed.length) {
        console.warn(`[spatial-light-card] ${verb.toLowerCase()} failed for ${failed.length} call(s):`, failed.map(f => f.reason));
        const idx = movedTo.indexOf(step);
        if (idx !== -1) movedTo.splice(idx, 1);
        cameFrom.push(step);           // keep it available to try again
        this._updateHistoryButtons();
        this._announce(`${verb} failed — try again`);
        return;
      }
      this._announce(`${verb}: ${count} ${count === 1 ? 'light' : 'lights'}`);
    });
  }

  _historyStepTitle(step, verb) {
    if (!step) return verb === 'Undo' ? 'Nothing to undo' : 'Nothing to redo';
    const kinds = { toggle: 'on/off', color: 'colour', brightness: 'brightness', temperature: 'colour temperature', effect: 'effect', adaptive: 'adaptive lighting', element: 'action', external: 'external change', scene: 'scene', shuffle: 'colour shuffle', palette: 'colour palette', combination: 'combination' };
    const what = kinds[step.kind] || 'change';
    const count = Object.keys(step.before).filter(id => !step.before[id].group).length;
    const shortcut = verb === 'Undo' ? 'Ctrl+Z' : 'Ctrl+Y';
    return count ? `${verb} ${what} · ${count} ${count === 1 ? 'light' : 'lights'} (${shortcut})` : `${verb} ${what} (${shortcut})`;
  }

  _updateHistoryButtons() {
    const undoBtn = this._els.undoBtn, redoBtn = this._els.redoBtn;
    if (!undoBtn || !redoBtn) return;
    const canUndo = this._lightUndoStack.length > 0;
    const canRedo = this._lightRedoStack.length > 0;
    const wasDisabled = undoBtn.classList.contains('disabled');
    const sync = (btn, enabled, step, verb) => {
      btn.classList.toggle('disabled', !enabled);
      btn.setAttribute('aria-disabled', enabled ? 'false' : 'true');
      btn.title = this._historyStepTitle(step, verb);
    };
    sync(undoBtn, canUndo, this._lightUndoStack[this._lightUndoStack.length - 1], 'Undo');
    sync(redoBtn, canRedo, this._lightRedoStack[this._lightRedoStack.length - 1], 'Redo');
    if (canUndo && wasDisabled) {
      // First time this session the button comes alive: one short pulse so the
      // eye learns where undo lives. Never repeated — it would become noise.
      if (!this._historyPulsed) {
        this._historyPulsed = true;
        undoBtn.classList.add('pulse');
        undoBtn.addEventListener('animationend', () => undoBtn.classList.remove('pulse'), { once: true });
      }
      this._maybeShowHistoryHint();
    }
  }

  /** One-time, per-device caption next to the buttons the first time undo becomes available. */
  _maybeShowHistoryHint() {
    const hint = this._els.historyHint;
    if (!hint) return;
    let seen = true;
    try {
      seen = !!window.localStorage.getItem(SpatialLightColorCard.UNDO_HINT_KEY);
      if (!seen) window.localStorage.setItem(SpatialLightColorCard.UNDO_HINT_KEY, '1');
    } catch (_) { /* storage unavailable → no hint */ }
    if (seen) return;
    hint.classList.add('visible');
    if (this._historyHintTimer) clearTimeout(this._historyHintTimer);
    this._historyHintTimer = setTimeout(() => { this._historyHintTimer = null; hint.classList.remove('visible'); }, 6000);
  }

  _renderHistoryButtons() {
    if (!this._config.undo) return '';
    return `
          <div class="history-group" role="group" aria-label="Undo and redo">
            <span class="history-hint" id="historyHint" aria-hidden="true">Changes can be undone</span>
            <div class="preset-separator history-separator" aria-hidden="true"></div>
            <button type="button" class="history-btn disabled" id="undoBtn" aria-label="Undo" aria-disabled="true" title="Nothing to undo"><ha-icon icon="mdi:undo" data-icon="mdi:undo"></ha-icon></button>
            <button type="button" class="history-btn disabled" id="redoBtn" aria-label="Redo" aria-disabled="true" title="Nothing to redo"><ha-icon icon="mdi:redo" data-icon="mdi:redo"></ha-icon></button>
          </div>`;
  }

  /** ---------- Grid snap ---------- */
  _shouldSnap(event) {
    return event?.altKey || !this._snapOnModifier;
  }
  _snapToGrid(x, y, event) {
    if (!this._shouldSnap(event)) return { x, y };
    const canvas = this._els.canvas;
    if (!canvas) return { x, y };
    const rect = canvas.getBoundingClientRect();
    const px = (x / 100) * rect.width;
    const py = (y / 100) * rect.height;
    const sx = Math.round(px / this._gridSize) * this._gridSize;
    const sy = Math.round(py / this._gridSize) * this._gridSize;
    return { x: (sx / rect.width) * 100, y: (sy / rect.height) * 100 };
  }

  /** ---------- Aggregated state of selected lights ---------- */
  _getControlledEntities() {
    if (this._selectedLights.size > 0) {
      // A member that is also covered by a selected group is served by the
      // group's call — drop it so it is not applied twice.
      const sel = this._safeSelectionOperands([...this._selectedLights]);
      const covered = new Set();
      for (const id of sel) this._expandGroupMembers(id).forEach(m => covered.add(m));
      return sel.filter(id => !covered.has(id));
    }
    if (this._config.default_entity) {
      return this._safeSelectionOperands([this._config.default_entity]);
    }
    return [];
  }

  _clampTemperature(value, range) {
    if (!range) return value;
    return Math.max(range.min, Math.min(range.max, value));
  }

  _clonePositions(source = this._config.positions) {
    return JSON.parse(JSON.stringify(source || {}));
  }

  _resolveTemperatureRange(controlled) {
    const explicitMin = Number.isFinite(this._config.temperature_min) ? this._config.temperature_min : null;
    const explicitMax = Number.isFinite(this._config.temperature_max) ? this._config.temperature_max : null;

    let minK = explicitMin ?? Infinity;
    let maxK = explicitMax ?? -Infinity;

    const pool = (controlled && controlled.length > 0) ? controlled : this._config.entities;

    pool.forEach(entity_id => {
      const st = this._hass?.states?.[entity_id];
      if (!st) return;
      const attrs = st.attributes || {};

      const minKelvinAttr = attrs.min_color_temp_kelvin != null ? Number(attrs.min_color_temp_kelvin) : NaN;
      const maxKelvinAttr = attrs.max_color_temp_kelvin != null ? Number(attrs.max_color_temp_kelvin) : NaN;
      if (Number.isFinite(minKelvinAttr) && Number.isFinite(maxKelvinAttr)) {
        minK = Math.min(minK, Math.round(minKelvinAttr));
        maxK = Math.max(maxK, Math.round(maxKelvinAttr));
        return;
      }

      const maxMireds = attrs.max_mireds != null ? Number(attrs.max_mireds) : NaN;
      const minMireds = attrs.min_mireds != null ? Number(attrs.min_mireds) : NaN;
      if (Number.isFinite(maxMireds) && Number.isFinite(minMireds)) {
        const warm = Math.round(1000000 / maxMireds);
        const cool = Math.round(1000000 / minMireds);
        minK = Math.min(minK, warm);
        maxK = Math.max(maxK, cool);
        return;
      }

      const colorTempKelvin = attrs.color_temp_kelvin != null ? Number(attrs.color_temp_kelvin) : NaN;
      if (Number.isFinite(colorTempKelvin)) {
        const current = Math.round(colorTempKelvin);
        minK = Math.min(minK, current);
        maxK = Math.max(maxK, current);
        return;
      }

      const colorTempMired = attrs.color_temp != null ? Number(attrs.color_temp) : NaN;
      if (Number.isFinite(colorTempMired)) {
        const current = Math.round(1000000 / colorTempMired);
        minK = Math.min(minK, current);
        maxK = Math.max(maxK, current);
      }
    });

    if (!Number.isFinite(minK)) minK = explicitMin ?? 2000;
    if (!Number.isFinite(maxK)) maxK = explicitMax ?? 6500;

    if (explicitMin != null) minK = explicitMin;
    if (explicitMax != null) maxK = explicitMax;

    minK = Math.max(1000, Math.round(minK));
    maxK = Math.min(10000, Math.round(maxK));

    if (minK >= maxK) {
      const base = Math.max(1000, Math.round((minK + maxK) / 2) || 3000);
      minK = Math.max(1000, base - 100);
      maxK = Math.max(minK + 100, base + 100);
    }

    return { min: minK, max: maxK };
  }

  _isEntityAvailable(id) {
    const st = this._hass?.states?.[id];
    if (!st) return false;
    return st.state !== 'unavailable' && st.state !== 'unknown';
  }

  // Returns the union of capabilities across `controlled` lights — a control
  // surface is enabled if ANY light in the selection supports it. Switches,
  // scenes, and unavailable entities don't contribute capabilities.
  _getControlCapabilities(controlled) {
    const RGB_MODES = SpatialLightColorCard.RGB_COLOR_MODES;
    const caps = { rgb: false, color_temp: false, brightness: false, anyLight: false };
    for (const id of controlled) {
      if (!id.startsWith('light.')) continue;
      if (!this._isEntityAvailable(id)) continue;
      caps.anyLight = true;
      const modes = this._hass?.states?.[id]?.attributes?.supported_color_modes;
      if (!Array.isArray(modes) || modes.length === 0) {
        // Older integrations may omit supported_color_modes — assume full capability
        // to avoid false negatives that disable working controls.
        caps.rgb = true; caps.color_temp = true; caps.brightness = true;
        continue;
      }
      if (modes.some(m => RGB_MODES.has(m))) caps.rgb = true;
      if (modes.includes('color_temp')) caps.color_temp = true;
      // Anything other than ['onoff'] alone supports brightness
      if (!(modes.length === 1 && modes[0] === 'onoff')) caps.brightness = true;
    }
    return caps;
  }

  // Returns the subset of `controlled` that are available `light.*` entities
  // and (optionally) support a specific capability ('rgb', 'color_temp', 'brightness').
  _getServiceTargets(controlled, capability) {
    const RGB_MODES = SpatialLightColorCard.RGB_COLOR_MODES;
    return controlled.filter(id => {
      if (!id.startsWith('light.')) return false;
      if (!this._isEntityAvailable(id)) return false;
      if (!capability) return true;
      const modes = this._hass?.states?.[id]?.attributes?.supported_color_modes;
      if (!Array.isArray(modes) || modes.length === 0) return true; // unknown → assume yes
      if (capability === 'rgb') return modes.some(m => RGB_MODES.has(m));
      if (capability === 'color_temp') return modes.includes('color_temp');
      if (capability === 'brightness') return !(modes.length === 1 && modes[0] === 'onoff');
      return true;
    });
  }

  _planGroupedDispatch(controlled, capability, effectName) {
    const inputList = Array.isArray(controlled) ? controlled : [];
    const empty = { groups: [], uncovered: [...inputList] };
    if (!this._zigbeeGroups || this._zigbeeGroups.size === 0) return empty;
    if (inputList.length < 2) return empty;

    const lightSet = new Set();
    for (const id of inputList) if (id.startsWith('light.')) lightSet.add(id);
    if (lightSet.size < 2) return empty;

    // Eligible groups: members entirely within selection, group entity
    // available, and group entity supports the requested capability.
    const candidates = [];
    for (const [groupId, members] of this._zigbeeGroups) {
      if (!(members instanceof Set) || members.size < 2) continue;
      let allIn = true;
      for (const m of members) { if (!lightSet.has(m)) { allIn = false; break; } }
      if (!allIn) continue;
      if (!this._isEntityAvailable(groupId)) continue;
      if (!this._groupSupportsCapability(groupId, capability, effectName)) continue;
      candidates.push({ groupId, members });
    }
    if (candidates.length === 0) return empty;

    // Choose a covering subset that minimizes
    //   cost = (# picked groups) + (# selected lights not covered),
    // i.e. the total number of Zigbee transmissions the platform will emit
    // (each groupcast is 1, each leftover unicast is 1). Set cover is
    // NP-hard in general, but with K candidates we only enumerate 2^K
    // subsets and home setups put K in the single digits. Bitmasks over
    // the selection make per-subset evaluation O(K). Above the cap we
    // fall back to greedy (H_d-approximation, suboptimal worst case but
    // robust for our cost function).
    const EXACT_CAP = 20;
    const pickedCands = candidates.length <= EXACT_CAP
      ? this._optimalCover(candidates, lightSet)
      : this._greedyCover(candidates, lightSet);
    if (pickedCands.length === 0) return empty;

    const coveredLights = new Set();
    for (const cand of pickedCands) for (const m of cand.members) coveredLights.add(m);

    // Uncovered: non-light entities pass through; lights pass through only
    // if not covered by a picked group.
    const uncovered = [];
    for (const id of inputList) {
      if (id.startsWith('light.') && coveredLights.has(id)) continue;
      uncovered.push(id);
    }
    return { groups: pickedCands.map(c => c.groupId), uncovered };
  }

  // Optimal cover by exhaustive subset enumeration. Each subset's coverage
  // is the bitwise OR of its candidates' member-index masks; the cost is
  // popcount(picked) + (|universe| - popcount(coverage)). For up to 30
  // selected lights the mask fits in a 32-bit Number; beyond that we use
  // BigInt so very large selections still work.
  _optimalCover(candidates, lightSet) {
    const K = candidates.length;
    if (K === 0) return [];
    const universe = [...lightSet];
    const N = universe.length;
    const idxOf = new Map(universe.map((id, i) => [id, i]));
    const useBig = N > 30;

    const masks = new Array(K);
    if (useBig) {
      for (let i = 0; i < K; i++) {
        let m = 0n;
        for (const id of candidates[i].members) {
          const idx = idxOf.get(id);
          if (idx !== undefined) m |= 1n << BigInt(idx);
        }
        masks[i] = m;
      }
    } else {
      for (let i = 0; i < K; i++) {
        let m = 0;
        for (const id of candidates[i].members) {
          const idx = idxOf.get(id);
          if (idx !== undefined) m |= 1 << idx;
        }
        masks[i] = m;
      }
    }

    const totalSubsets = 1 << K;
    let bestCost = N;          // empty subset: 0 groups, all uncovered
    let bestMask = 0;
    if (useBig) {
      for (let s = 1; s < totalSubsets; s++) {
        let cov = 0n;
        let cnt = 0;
        for (let i = 0; i < K; i++) {
          if (s & (1 << i)) { cov |= masks[i]; cnt++; }
        }
        let covered = 0;
        let x = cov;
        while (x > 0n) { if (x & 1n) covered++; x >>= 1n; }
        const cost = cnt + N - covered;
        if (cost < bestCost) { bestCost = cost; bestMask = s; }
      }
    } else {
      for (let s = 1; s < totalSubsets; s++) {
        let cov = 0;
        let cnt = 0;
        for (let i = 0; i < K; i++) {
          if (s & (1 << i)) { cov |= masks[i]; cnt++; }
        }
        // 32-bit Hamming weight (SWAR)
        let v = cov;
        v = v - ((v >>> 1) & 0x55555555);
        v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
        const covered = (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
        const cost = cnt + N - covered;
        if (cost < bestCost) { bestCost = cost; bestMask = s; }
      }
    }

    const picked = [];
    for (let i = 0; i < K; i++) if (bestMask & (1 << i)) picked.push(candidates[i]);
    return picked;
  }

  _greedyCover(candidates, lightSet) {
    const remaining = new Set(lightSet);
    const remainingCandidates = new Set(candidates);
    const picked = [];
    while (remainingCandidates.size > 0) {
      let best = null;
      let bestCount = 0;
      for (const cand of remainingCandidates) {
        let count = 0;
        for (const m of cand.members) if (remaining.has(m)) count++;
        if (count > bestCount) { best = cand; bestCount = count; }
      }
      if (!best || bestCount < 2) break;
      picked.push(best);
      for (const m of best.members) remaining.delete(m);
      remainingCandidates.delete(best);
    }
    return picked;
  }

  _groupSupportsCapability(groupId, capability, effectName) {
    if (!capability) return true;
    const attrs = this._hass?.states?.[groupId]?.attributes || {};
    const modes = attrs.supported_color_modes;
    if (capability === 'rgb') {
      if (!Array.isArray(modes) || modes.length === 0) return true;
      return modes.some(m => SpatialLightColorCard.RGB_COLOR_MODES.has(m));
    }
    if (capability === 'color_temp') {
      if (!Array.isArray(modes) || modes.length === 0) return true;
      return modes.includes('color_temp');
    }
    if (capability === 'effect') {
      const list = attrs.effect_list;
      return Array.isArray(list) && list.includes(effectName);
    }
    return true;
  }

  async _initZigbeeGroupTracking() {
    if (this._zigbeeGroupsLoaded || this._zigbeeGroupsLoading) return;
    this._loadZigbeeGroups();
    if (this._zigbeeGroupsUnsub || !this._hass?.connection) return;
    try {
      this._zigbeeGroupsUnsub = await this._hass.connection.subscribeEvents(
        () => {
          if (this._zigbeeGroupsRefreshTimer) clearTimeout(this._zigbeeGroupsRefreshTimer);
          this._zigbeeGroupsRefreshTimer = setTimeout(() => {
            this._zigbeeGroupsLoaded = false;
            this._loadZigbeeGroups();
          }, 1000);
        },
        'entity_registry_updated'
      );
    } catch (_) { /* subscription not available — non-fatal */ }
  }

  async _loadZigbeeGroups() {
    if (!this._hass || this._zigbeeGroupsLoading) return;
    this._zigbeeGroupsLoading = true;
    try {
      const ents = this._hass.entities || {};
      const states = this._hass.states || {};
      // Candidates: mqtt-platform light.* entities. `hass.entities` ships with
      // the display registry which exposes `platform`; this filters out non-
      // Z2M lights (Hue, ZHA, etc.) before the heavier per-entity fetch.
      const candidates = Object.keys(states).filter(id => {
        if (!id.startsWith('light.')) return false;
        const reg = ents[id];
        return reg && reg.platform === 'mqtt';
      });

      const groups = new Map();
      await Promise.all(candidates.map(async (id) => {
        try {
          const entry = await this._hass.callWS({
            type: 'config/entity_registry/get',
            entity_id: id,
          });
          const members = entry?.capabilities?.group_entities;
          if (Array.isArray(members) && members.length >= 2) {
            groups.set(id, new Set(members));
          }
        } catch (_) { /* ignore per-entity failures */ }
      }));

      this._zigbeeGroups = groups;
      this._zigbeeGroupsLoaded = true;
      // Group shape and icon depend on group membership; refresh once known.
      if (groups.size > 0 && this.shadowRoot?.querySelector('.light')) {
        this._rerenderLightIconsOnly();
        this.updateLights();
      }
      if (this._config.show_matching_scenes || this._config.shuffle_colors) this._refreshGroupPresets();
    } finally {
      this._zigbeeGroupsLoading = false;
    }
  }

  _getControlContext() {
    const controlled = this._getControlledEntities();

    let bTot = 0, bCnt = 0;
    let tTot = 0, tCnt = 0;
    let rgbTot = [0, 0, 0], rgbCnt = 0;

    controlled.forEach(id => {
      const st = this._hass?.states?.[id];
      if (!st || st.state !== 'on') return;
      if (st.attributes.brightness != null) {
        bTot += st.attributes.brightness; bCnt++;
      }
      if (st.attributes.color_temp_kelvin != null) {
        const k = Math.round(Number(st.attributes.color_temp_kelvin));
        if (Number.isFinite(k)) { tTot += k; tCnt++; }
      } else if (st.attributes.color_temp != null && Number(st.attributes.color_temp) > 0) {
        const k = Math.round(1000000 / Number(st.attributes.color_temp));
        if (Number.isFinite(k)) { tTot += k; tCnt++; }
      }
      if (Array.isArray(st.attributes.rgb_color)) {
        rgbTot[0] += st.attributes.rgb_color[0];
        rgbTot[1] += st.attributes.rgb_color[1];
        rgbTot[2] += st.attributes.rgb_color[2];
        rgbCnt++;
      }
    });

    const lastRGB = rgbCnt > 0
      ? [Math.round(rgbTot[0] / rgbCnt), Math.round(rgbTot[1] / rgbCnt), Math.round(rgbTot[2] / rgbCnt)]
      : null;

    const range = this._resolveTemperatureRange(controlled);

    const rel=this._config.relative_brightness?this._relativeBrightnessTargets(controlled):[];
    const active=rel.filter(id=>this._hass?.states?.[id]?.state==='on').map(id=>this._hass.states[id].attributes?.brightness).filter(Number.isFinite);
    const avgBrightness = rel.length?(active.length?Math.max(...active):0):(bCnt ? Math.round(bTot / bCnt) : 128);
    const avgTemperatureRaw = tCnt ? Math.round(tTot / tCnt) : Math.round((range.min + range.max) / 2);
    const avgTemperature = this._clampTemperature(avgTemperatureRaw, range);

    return {
      controlled,
      avgState: {
        brightness: avgBrightness,
        temperature: avgTemperature,
        color: lastRGB,
      },
      tempRange: range,
    };
  }

  /** ---------- Rendering ---------- */
  _renderAll() {
    this._closeSceneDialog();
    // Releases any in-flight pointer capture, drag/long-press timers, and
    // commits any pending slider value before the shadow DOM is rebuilt
    // (otherwise the gesture's listeners are attached to elements we're about
    // to destroy and the user's pending input is lost).
    this._cancelActiveInteractions();

    // The shadow DOM is about to be wiped — the new canvas elements will be
    // blank, so any cached "last drawn at this size" key from the previous
    // render is now stale. Without clearing this, the cache check in
    // `drawColorWheel` would short-circuit and leave the new canvas empty.
    this._colorWheelLastSize = null;
    this._colorWheelZeroRetries = 0;
    this._labelLayoutKey=null;
    this._disposeSharedBackend();
    this._syncDynamicDoors(false);
    this._sharedFieldLastKey=null;

    const controlContext = this._getControlContext();
    const avgState = controlContext.avgState;
    const showControls = this._config.always_show_controls || this._selectedLights.size > 0 || this._config.default_entity;
    const controlsPosition = this._config.controls_below ? 'below' : 'floating';
    const showHeader = !!this._config.title;

    this.shadowRoot.innerHTML = `
      <style>
        ${this._styles()}
      </style>
      <ha-card>
        ${showHeader ? this._renderHeader() : ''}
        ${this._floorplanSource?'<div class="floorplan-source-status" id="floorplanSourceStatus" role="status"><span></span><button type="button">Refresh</button></div>':''}
        <div class="canvas-wrapper">
          <div class="canvas${(this._config.canvas_touch_scroll && this._lockPositions && !this._editPositionsMode) ? ' touch-scroll' : ''}" id="canvas" role="application" aria-label="Spatial light control area" style="${this._canvasBackgroundStyle()}">
            ${this._config.floorplan_geometry ? this._renderImportedPlan() : '<div class="grid"></div>'}
            ${this._config.glow_renderer==='shared'?'<canvas class="shared-light-field" aria-hidden="true"></canvas>':''}
            ${this._config.entities.length === 0 ? this._renderEmptyState() : this._renderLightsHTML()}
            ${this._config.show_multi_select?'<button class="multi-select-toggle" id="multiSelectToggle" type="button" aria-pressed="'+!!this._multiSelect+'" title="Tap lights to add or remove them from the selection" aria-label="Multi-select lights"><ha-icon icon="mdi:checkbox-multiple-marked-outline"></ha-icon><span>Multi-select</span></button>':''}
            ${this._renderCanvasElementsHTML()}
            ${controlsPosition === 'floating' ? this._renderControlsFloating(showControls, controlContext) : ''}
          </div>
          ${controlsPosition === 'below' ? this._renderControlsBelow(controlContext) : ''}
        </div>
        ${this._renderYamlModal()}
        <div class="sr-announcer" aria-live="polite"></div>
      </ha-card>
      ${this._renderLargeColorWheel()}
    `;

    // Cache refs once
    this._els.canvas = this.shadowRoot.getElementById('canvas');
    this._applyAutoImageAspect();
    this._els.controlsFloating = this.shadowRoot.getElementById('controlsFloating');
    this._els.controlsBelow = this.shadowRoot.getElementById('controlsBelow');
    this._els.powerToggle = this.shadowRoot.getElementById('powerToggle');
    this._els.brightnessSlider = this.shadowRoot.getElementById('brightnessSlider');
    this._els.brightnessValue = this.shadowRoot.getElementById('brightnessValue');
    this._els.temperatureSlider = this.shadowRoot.getElementById('temperatureSlider');
    this._els.temperatureValue = this.shadowRoot.getElementById('temperatureValue');
    this._els.colorWheel = this.shadowRoot.getElementById('colorWheelMini');
    this._els.yamlModal = this.shadowRoot.getElementById('yamlModal');
    this._els.yamlOutput = this.shadowRoot.getElementById('yamlOutput');
    // Populate the YAML modal contents via textContent (NOT innerHTML) so that
    // user-controlled config values (title, labels, entity IDs, etc.) cannot
    // become HTML at render time.
    if (this._els.yamlOutput) {
      this._els.yamlOutput.textContent = this._generateYAML();
    }
    this._els.colorWheelOverlay = this.shadowRoot.getElementById('colorWheelOverlay');
    this._els.colorWheelLarge = this.shadowRoot.getElementById('colorWheelLarge');
    this._els.colorWheelMagnifier = this.shadowRoot.getElementById('colorWheelMagnifier');
    this._els.colorWheelMagnifierCanvas = this.shadowRoot.getElementById('colorWheelMagnifierCanvas');
    this._els.colorWheelPreviewSwatch = this.shadowRoot.getElementById('colorWheelPreviewSwatch');
    this._els.announcer = this.shadowRoot.querySelector('.sr-announcer');
    this._els.undoBtn = this.shadowRoot.getElementById('undoBtn');
    this._els.redoBtn = this.shadowRoot.getElementById('redoBtn');
    this._els.historyHint = this.shadowRoot.getElementById('historyHint');
    if (this._els.undoBtn) this._els.undoBtn.addEventListener('click', (e) => { e.stopPropagation(); this._undoLightState(); });
    if (this._els.redoBtn) this._els.redoBtn.addEventListener('click', (e) => { e.stopPropagation(); this._redoLightState(); });
    this._updateHistoryButtons();

    if (this._colorWheelObserver) {
      this._colorWheelObserver.disconnect();
      this._colorWheelObserver = null;
    }
    if (this._els.colorWheel && typeof window !== 'undefined' && 'ResizeObserver' in window) {
      this._colorWheelObserver = new ResizeObserver(() => {
        this._requestColorWheelDraw(true);
      });
      this._colorWheelObserver.observe(this._els.colorWheel);
    }

    // Watch the main canvas so glow walls re-render when its size changes
    // (initial layout flush, browser resize, dashboard tab becoming visible).
    // Previously the original code happened to recompute walls on the next
    // `set hass` push — but with the relevance-diff in `set hass`, an
    // unrelated state push would no longer trigger that, so walls could stay
    // unrendered for a long time after first paint. This observer makes wall
    // rendering independent of HA state events.
    if (this._canvasObserver) {
      this._canvasObserver.disconnect();
      this._canvasObserver = null;
    }
    if (this._els.canvas && typeof window !== 'undefined' && 'ResizeObserver' in window) {
      this._canvasObserver = new ResizeObserver(() => {
        this._repositionLabels();
        this._placeMultiSelectToggle();
        // Leading + trailing debounce. The leading call keeps the initial
        // layout flush instant (this observer is what renders walls on first
        // paint); during a continuous window resize the per-frame size
        // changes miss every mask cache, so intermediate frames coalesce
        // into one trailing recompute at the settled size.
        const now = Date.now();
        if (!this._glowResizeLast || now - this._glowResizeLast > 250) {
          this._glowResizeLast = now;
          this._updateAllGlows();
          return;
        }
        this._glowResizeLast = now;
        if (this._glowResizeTimer) clearTimeout(this._glowResizeTimer);
        this._glowResizeTimer = setTimeout(() => {
          this._glowResizeTimer = null;
          this._updateAllGlows();
        }, 150);
      });
      this._canvasObserver.observe(this._els.canvas);
    }

    this._attachEventListeners();
    const multi=this.shadowRoot.getElementById('multiSelectToggle');
    if(multi){
      this._placeMultiSelectToggle();
      multi.addEventListener('pointerdown',e=>e.stopPropagation());
      multi.addEventListener('click',e=>{e.stopPropagation();this._multiSelect=!this._multiSelect;this._lastTap=null;multi.setAttribute('aria-pressed',String(this._multiSelect));this._announce(this._multiSelect?'Multi-select enabled. Tap lights to add or remove.':'Multi-select disabled');});
    }
    this._attachFloatingControls();
    if(this._floorplanSource){
      this.shadowRoot.getElementById('floorplanSourceStatus')?.querySelector('button')?.addEventListener('click',()=>this._reloadFloorplanSource());
      this._updateFloorplanSourceStatus();
    }
    if ((showControls || this._config.always_show_controls) && this._els.colorWheel) {
      const raf = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : (cb) => setTimeout(cb, 16);
      raf(() => {
        this._requestColorWheelDraw(true);
      });
      this._updateControlValues(controlContext);
    }
    this._syncOverlayState();
    this.updateLights();
    this._refreshEntityIcons();
    requestAnimationFrame(() => this._updateSeparatorVisibility());
    // The canvas ResizeObserver registered above fires on initial observation
    // with the post-layout size, so glow walls get a definitive recompute as
    // soon as the canvas is laid out — no extra rAF needed here.
    // ha-icon often upgrades over several frames as the MDI iconset loads;
    // and the color-wheel canvas needs the parent controls box to be laid
    // out before it has a non-zero size. Both can be intermittent on cold
    // loads. Run a short rAF-chained recovery — each call is idempotent and
    // bails as soon as everything is rendered.
    let recoveryTicks = 0;
    const recoveryTick = () => {
      if (recoveryTicks++ >= 8 || !this.shadowRoot) return;
      this._refreshEntityIcons();
      // Force-redraw the wheel each tick. `drawColorWheel` skips when the
      // canvas size hasn't changed, so this is a no-op once the wheel is
      // painted. When the parent controls box transitions from
      // `display: none` → `display: grid` (selection arrives), the canvas
      // gets a real size and the next tick paints it.
      if (this._els.colorWheel) this._requestColorWheelDraw(true);
      requestAnimationFrame(recoveryTick);
    };
    requestAnimationFrame(recoveryTick);
    this._subscribeTemplates();
  }

  _styles() {
    return `
      *, *::before, *::after { box-sizing: border-box; }
      :host {
        margin: 0; padding: 0;

        --font-sans: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Roboto', 'Helvetica Neue', Arial, sans-serif;

        --radius-sm: 6px; --radius-md: 8px; --radius-lg: 12px; --radius-full: 9999px;

        --transition-fast: 120ms cubic-bezier(0.4,0,0.2,1);
        --transition-base: 200ms cubic-bezier(0.4,0,0.2,1);

        /* Theme tokens (mode palette + user overrides) — injected last so
           they win over the static defaults above (e.g. --radius-lg). */
        ${this._themeTokens()}
      }
      @media (prefers-reduced-motion: reduce) {
        :host { --transition-fast: 0ms; --transition-base: 0ms; }
        * { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; }
      }
      ha-card {
        ${(this._config.theme_mode === 'auto' || this._config.theme_mode == null) && !(this._config.theme && this._config.theme.card_background)
          ? '/* auto theme: let ha-card style itself from the dashboard theme (background, border, radius, backdrop blur on glass themes) */'
          : 'background: var(--surface-primary);'}
        overflow: hidden;
        font-family: var(--font-sans);
        position: relative;
        z-index: 0;
      }

      .header {
        padding: 16px 20px; display: flex; justify-content: space-between; align-items: center;
        border-bottom: 1px solid var(--border-subtle); background: var(--header-bg, var(--surface-secondary));
        backdrop-filter: var(--header-backdrop, none);
      }
      .title { font-size: 14px; font-weight: 600; color: var(--text-secondary); letter-spacing: -0.01em; }

      /* Visually hidden (but not display:none, which screen readers skip)
         polite live region for announcing action outcomes non-visually. */
      .sr-announcer {
        position: absolute; width: 1px; height: 1px;
        padding: 0; margin: -1px; border: 0;
        overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap;
      }

      .canvas-wrapper { position: relative; }
      .canvas {
        position: relative; width: 100%; background: var(--canvas-bg, var(--surface-primary));
        ${this._config.aspect_ratio
          ? `aspect-ratio: ${this._config.aspect_ratio.w} / ${this._config.aspect_ratio.h}; height: auto;`
          : `height: ${this._config.canvas_height}px;`}
        overflow: hidden; user-select: none; touch-action: none;
      }
      /* Locked mode with canvas_touch_scroll: touch-action auto, with gesture
         ownership decided in JS (_handleCanvasTouchMove) on the first
         cancelable touchmove — pan-y's own heuristic reclaimed any drag with
         early vertical movement, i.e. most attempts to draw a selection box.
         Edit mode keeps touch-action:none so drags aren't stolen by scroll. */
      .canvas.touch-scroll { touch-action: auto; }
      .canvas::before {
        content: ''; position: absolute; inset: 0;
        background-image: var(--canvas-background-image, none);
        background-size: var(--canvas-background-size, cover);
        background-position: var(--canvas-background-position, center);
        background-repeat: var(--canvas-background-repeat, no-repeat);
        mix-blend-mode: var(--canvas-background-blend-mode, normal);
        opacity: var(--canvas-background-opacity, 1);
        pointer-events: none; z-index: 0;
      }
      .floorplan-source-status { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:6px 12px; font-size:12px; color:var(--text-secondary); }
      .floorplan-source-status button { font:inherit; color:var(--accent-primary); background:transparent; border:0; cursor:pointer; padding:6px; }
      .floorplan-source-status button:disabled { opacity:.5; cursor:default; }
      .floorplan-source-status[hidden] { display:none; }
      .shared-light-field { position:absolute; inset:0; width:100%; height:100%; z-index:0; pointer-events:none; }
      .shared-light-field[hidden] { display:none; }
      .multi-select-toggle { position:absolute; right:8px; top:8px; z-index:48; border:1px solid var(--border-medium); border-radius:999px; padding:6px 9px; min-height:36px; display:flex; align-items:center; gap:4px; background:var(--surface-elevated); color:var(--text-secondary); font:inherit; font-size:11px; cursor:pointer; }
      .multi-select-toggle[data-corner$="left"] { right:auto; left:8px; }
      .multi-select-toggle[data-corner^="bottom"] { top:auto; bottom:8px; }
      .multi-select-toggle.icon-only { padding:0; width:36px; justify-content:center; }
      .multi-select-toggle.icon-only span { display:none; }
      .multi-select-toggle[aria-pressed="true"] { color:var(--accent-primary); border-color:var(--accent-primary); }
      .multi-select-toggle ha-icon { --mdc-icon-size:18px; }
      .canvas.selecting .multi-select-toggle { visibility:hidden; }
      .canvas:has(.shared-light-field) .light[data-entity^="light."] .light-glow { display:none; }
      .imported-floorplan { position:absolute; inset:0; width:100%; height:100%; z-index:0; pointer-events:none; overflow:hidden; font-family:inherit; }
      .imported-floorplan * { pointer-events:none; }
      .grid {
        position: absolute; inset: 0;
        background-image: radial-gradient(circle, var(--grid-dots) 1px, transparent 1px);
        background-size: ${this._gridSize}px ${this._gridSize}px; pointer-events: none;
      }

      .light {
        --light-size: ${this._config.light_size}px;
        --icon-scale: 1;
        position: absolute; width: var(--light-size); height: var(--light-size); border-radius: var(--radius-full);
        transform: translate(-50%,-50%); cursor: ${(this._lockPositions && !this._editPositionsMode) ? 'pointer' : 'grab'};
        display:flex; align-items:center; justify-content:center; flex-direction:column;
        z-index: 1;
        transition: opacity 200ms ease, filter 200ms ease;
      }
      /* H22: dropped box-shadow and border-color from the transition.
         Mobile caches box-shadow color transitions that resolve through
         var(--light-color) and does not refresh the rendered shadow when
         the variable changes mid-transition, leaving the old color stuck
         outside the light. Color changes are instant now; background-color
         still fades for the body color in standard mode. */
      .light::before { content:''; position:absolute; inset:0; border-radius:inherit; background:inherit; box-shadow: var(--shadow-sm); transition: border-width 200ms ease, background-color 200ms ease, inset 200ms ease; }
      .light.on::after {
        content:''; position:absolute; inset:-6px; border-radius:inherit; background:inherit; filter: blur(10px);
        opacity: 0.22; z-index: -1;
      }
      /* Group entities: a rounded diamond. The body is drawn by ::before
         (rotated) from --light-bg so selection rings and glow follow the
         shape, while the icon stays upright. */
      .light.is-group:not(.icon-only):not(.minimal-ui) { background: transparent !important; }
      .light.is-group:not(.icon-only):not(.minimal-ui)::before,
      .light.is-group:not(.icon-only):not(.minimal-ui)::after {
        background: var(--light-bg, var(--light-off-bg, linear-gradient(135deg,#3a3a3a 0%, #2a2a2a 100%)));
        border-radius: 22%; transform: rotate(45deg) scale(0.85);
      }
      .light.is-group.off:not(.icon-only):not(.minimal-ui)::before { background: var(--light-off-bg, linear-gradient(135deg,#3a3a3a 0%, #2a2a2a 100%)); }
      /* Remove forced gradient, allow JS to override background if needed */
      .light.off { opacity: 0.55; }
      .light.off:not([style*="background"]) { background: var(--light-off-bg, linear-gradient(135deg,#3a3a3a 0%, #2a2a2a 100%)); }
      .light.off::after { display:none; }

      /* Icon-only mode styles */
      .light.icon-only {
        background: transparent !important;
      }
      .light.icon-only::before {
        background: transparent;
        box-shadow: none;
        border: 2px solid var(--light-border-baked, var(--light-color, rgba(255,255,255,0.3)));
      }
      .light.icon-only.on::before {
        border-color: var(--light-border-baked, var(--light-color, #ffa500));
        box-shadow: var(--light-shadow-baked, 0 0 8px var(--light-color, #ffa500));
      }
      .light.icon-only.off::before {
        border-color: rgba(255,255,255,0.25);
        box-shadow: none;
      }
      .light.icon-only::after {
        display: none;
      }
      .light.icon-only .light-icon-mdi {
        color: var(--light-color, rgba(255,255,255,0.7));
        filter: drop-shadow(0 1px 3px rgba(0,0,0,0.8));
      }
      .light.icon-only.off .light-icon-mdi {
        color: rgba(255,255,255,0.6);
      }
      .light.icon-only.off { opacity: 0.8; }
      /* Selection indicator for icon-only mode */
      .light.icon-only.selected::before {
        border-color: var(--accent-primary);
        border-width: 2.5px;
        background: color-mix(in srgb, var(--accent-primary) 10%, transparent);
        box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent-primary) 30%, transparent), 0 0 12px color-mix(in srgb, var(--accent-primary) 55.00000000000001%, transparent);
      }
      .light.icon-only.selected.on::before {
        border-color: var(--accent-primary);
        background: color-mix(in srgb, var(--accent-primary) 8%, transparent);
        box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent-primary) 30%, transparent), 0 0 12px color-mix(in srgb, var(--accent-primary) 55.00000000000001%, transparent), var(--light-shadow-baked, 0 0 8px var(--light-color, #ffa500));
      }

      /* Minimal UI mode - hides circles completely, shows only icons */
      .light.minimal-ui {
        background: transparent !important;
      }
      .light.minimal-ui::before {
        background: transparent;
        box-shadow: none;
        border: none;
      }
      .light.minimal-ui::after {
        display: none;
      }
      .light.minimal-ui .light-icon-mdi {
        color: var(--light-color, rgba(255,255,255,0.85));
        filter: drop-shadow(0 1px 4px rgba(0,0,0,0.9)) drop-shadow(0 0 2px rgba(0,0,0,0.5));
      }
      .light.minimal-ui.on .light-icon-mdi {
        /* Colored glow comes from .light-halo, not the drop-shadow filter.
           iOS clipped the var-resolved drop-shadow to the icon's bounding
           rectangle and cached it, leaving a visible rectangle of stale
           color around the icon after color changes. */
        filter: drop-shadow(0 1px 3px rgba(0,0,0,0.8));
      }
      .light.minimal-ui.off .light-icon-mdi {
        color: rgba(255,255,255,0.55);
      }
      .light.minimal-ui.off {
        opacity: 1;
      }
      /* Show circle with accent highlight when selected in minimal mode */
      .light.minimal-ui.selected::before {
        border: 2px solid var(--accent-primary);
        background: color-mix(in srgb, var(--accent-primary) 12%, transparent);
        box-shadow: 0 0 10px color-mix(in srgb, var(--accent-primary) 45%, transparent);
      }
      .light.minimal-ui.selected.on::before {
        border-color: var(--accent-primary);
        background: color-mix(in srgb, var(--accent-primary) 8%, transparent);
        box-shadow: 0 0 10px color-mix(in srgb, var(--accent-primary) 45%, transparent), var(--light-shadow-baked, 0 0 8px var(--light-color, #ffa500));
      }

      /* Glow element — works in all display modes (cone, round, oval, beam, spotlight, bar) */
      .light-glow {
        position: absolute;
        left: 50%;
        top: 50%;
        width: 60px;
        height: 0;
        transform-origin: 50% 0%;
        pointer-events: none;
        z-index: -1;
        opacity: 0;
        transition: opacity 400ms ease, height 400ms ease;
      }
      /* Reduce glow for unselected lights when a selection is active.
         Note: the parent .light already gets brightness/saturate dimming,
         so only add extra dimming on the glow itself for stronger visual separation. */
      .canvas.has-selection .light:not(.selected) .light-glow {
        opacity: 0.3 !important;
      }

      /* Colored halo for icon-only / minimal-ui modes. Replaces the
         icon's colored drop-shadow filter (which mobile clips to the
         icon bounding rectangle and caches aggressively). A sibling
         div with background-color plus a static blur filter keeps the
         CSS variable in a property mobile invalidates reliably, and
         the halo has its own bounds so it can extend past the icon
         rectangle without clipping. */
      .light-halo {
        /* A 2px invisible point whose box-shadow renders the soft
           colored glow. Using box-shadow instead of filter:blur means
           there's no filter region — the shadow paints as part of the
           canvas's normal rendering and isn't clipped to a rectangular
           layer bounding box. The .light element no longer has
           will-change either, so neither parent nor halo is promoted
           to a permanent compositor layer. box-shadow is set inline by
           updateLights with the color baked in literally. */
        position: absolute;
        left: 50%;
        top: 50%;
        width: 2px;
        height: 2px;
        transform: translate(-50%, -50%);
        border-radius: 50%;
        background: transparent;
        opacity: 0;
        pointer-events: none;
        z-index: -1;
      }
      .canvas.has-selection .light:not(.selected) .light-halo {
        opacity: 0.25 !important;
      }

      .light-icon-emoji { font-size: calc(32px * var(--icon-scale, 1)); line-height: 1; filter: drop-shadow(0 1px 2px rgba(0,0,0,0.6)); transform: var(--icon-transform, none); }
      .light-icon-mdi { --mdc-icon-size: calc(32px * var(--icon-scale, 1)); color: rgba(255,255,255,0.92); filter: drop-shadow(0 1px 2px rgba(0,0,0,0.6)); transform: var(--icon-transform, none); }

      .light-label {
        position: absolute; top: calc(100% + 8px); left: 50%;
        transform: translateX(calc(-50% + var(--label-offset, 0px)));
        padding: 4px 8px; background: var(--label-bg, var(--surface-elevated)); color: var(--label-text, var(--text-primary));
        backdrop-filter: var(--controls-below-backdrop, none);
        font-size: 11px; font-weight: 600; border-radius: var(--radius-sm); white-space: nowrap; pointer-events: none;
        opacity: 0; transition: opacity var(--transition-fast); z-index: 5; border: 1px solid var(--border-subtle);
      }
      /* Label position variants to avoid overlap with nearby lights */
      .light-label[data-pos="above"] { top: auto; bottom: calc(100% + 8px); left: 50%; transform: translateX(calc(-50% + var(--label-offset, 0px))); }
      .light-label[data-pos="right"] { top: 50%; left: calc(100% + 8px); transform: translateY(calc(-50% + var(--label-offset, 0px))); }
      .light-label[data-pos="left"] { top: 50%; left: auto; right: calc(100% + 8px); transform: translateY(calc(-50% + var(--label-offset, 0px))); }
      /* Only show label on hover for devices with a real pointer (mouse/trackpad).
         On touch, :hover sticks from pointerdown but _repositionLabels() doesn't
         run until pointerup (selection), causing a 1-frame flash at the stale position. */
      @media (hover: hover) {
        .light:hover .light-label { opacity: 1; }
      }

      .light.selected { z-index: 3; }
      .light.selected::before {
        box-shadow: 0 0 0 2.5px color-mix(in srgb, var(--accent-primary) 90%, transparent), 0 0 0 5px color-mix(in srgb, var(--accent-primary) 25%, transparent), 0 0 15px color-mix(in srgb, var(--accent-primary) 50%, transparent);
      }
      /* Selected through a group: dashed ring, so it reads as "covered by
         the group you tapped", not as an individually selected light. */
      .light.selected.via-group::before {
        box-shadow: 0 0 0 5px color-mix(in srgb, var(--accent-primary) 14%, transparent), 0 0 12px color-mix(in srgb, var(--accent-primary) 35%, transparent);
        outline: 2.5px dashed color-mix(in srgb, var(--accent-primary) 90%, transparent); outline-offset: 1px;
      }
      /* The selected group itself: a double ring. */
      .light.selected.group-selected::before {
        box-shadow: 0 0 0 2.5px color-mix(in srgb, var(--accent-primary) 95%, transparent), 0 0 0 5px var(--surface-primary, #111), 0 0 0 7px color-mix(in srgb, var(--accent-primary) 70%, transparent), 0 0 18px color-mix(in srgb, var(--accent-primary) 50%, transparent);
      }
      /* Selected off lights should be more visible than normal off lights */
      .light.selected.off { opacity: 0.82; }
      .light.selected.off.icon-only { opacity: 0.92; }
      .light.selected.off.minimal-ui { opacity: 1; }
      /* Always show label for selected lights */
      .light.selected .light-label { opacity: 1; }
      /* Dim unselected lights when a selection is active to increase contrast */
      .canvas.has-selection .light:not(.selected) { filter: brightness(0.55) saturate(0.6); }
      .canvas.has-selection .light.off:not(.selected) { filter: brightness(0.45) saturate(0.5); }

      .light.preset-highlight::before {
        box-shadow: 0 0 0 2.5px rgba(255,255,255,0.7), 0 0 16px rgba(255,255,255,0.35) !important;
      }
      .light.preset-highlight { z-index: 4; filter: brightness(1.2) !important; }
      /* Raise hovered light above siblings so its label isn't hidden behind other lights.
         Placed after .selected and .preset-highlight so hover z-index wins on same specificity. */
      .light:hover { z-index: 7; }

      .light.dragging { cursor: grabbing; z-index: 8; transform: translate(-50%,-50%) scale(1.04); }

      /* H18: visible focus rings. The card disables outlines elsewhere; these
         rules give keyboard users a clear indicator on every interactive
         element (only when navigating by keyboard, thanks to :focus-visible). */
      .light:focus { outline: none; }
      .light:focus-visible {
        outline: 2px solid var(--accent-primary, #6366f1);
        outline-offset: 4px;
        z-index: 9;
      }
      .color-preset:focus, .temp-preset:focus, .effect-preset:focus { outline: none; }
      .color-preset:focus-visible::after,
      .temp-preset:focus-visible,
      .effect-preset:focus-visible {
        box-shadow: 0 0 0 2px var(--accent-primary, #6366f1), 0 0 0 4px color-mix(in srgb, var(--accent-primary) 35%, transparent);
      }
      .canvas-element:focus { outline: none; }
      .canvas-element:focus-visible {
        outline: 2px solid var(--accent-primary, #6366f1);
        outline-offset: 2px;
      }
      .slider:focus-visible {
        outline: 2px solid var(--accent-primary, #6366f1);
        outline-offset: 4px;
        border-radius: 9999px;
      }

      /* H21: forced-colors / Windows High Contrast support. CSS shadows and
         many colors are stripped in this mode, so we fall back to system
         colors and rely on borders/outlines for state. */
      @media (forced-colors: active) {
        .light { border: 1px solid CanvasText; background: Canvas !important; }
        .light.selected { outline: 2px solid Highlight; outline-offset: 2px; }
        .light.unavailable { border-style: dashed; }
        .light-status-badge {
          background: ButtonFace !important;
          color: ButtonText !important;
          border: 1px solid CanvasText;
        }
        .color-preset, .temp-preset, .effect-preset { border: 1px solid CanvasText; }
        .power-toggle { background: ButtonFace; color: ButtonText; border: 1px solid ButtonText; }
        .history-btn { color: ButtonText; }
        .history-btn::before { background: ButtonFace; border-color: ButtonText; }
        .power-toggle.on { background: Highlight; color: HighlightText; border-color: Highlight; }
        .power-toggle:focus-visible { outline: 2px solid Highlight; }
        .color-preset.active, .temp-preset.active, .effect-preset.active {
          outline: 2px solid Highlight; outline-offset: 1px;
        }
        .light:focus-visible,
        .color-preset:focus-visible,
        .temp-preset:focus-visible,
        .effect-preset:focus-visible,
        .canvas-element:focus-visible,
        .slider:focus-visible { outline: 2px solid Highlight; }
        .selection-box { border-color: Highlight; background: transparent; }
        .preset-separator { background: CanvasText; }
      }

      /* H10: unavailable indicator. Light is dimmed + slightly desaturated;
         a small amber "?" badge sits in the top-right of the circle, scaled
         relative to the light so it stays proportional at any light_size. */
      .light.unavailable { opacity: 0.55; filter: grayscale(0.5); }
      .light.unavailable.selected { opacity: 0.75; }
      .light-status-badge {
        position: absolute;
        top: -4%; right: -4%;
        width: 30%; height: 30%;
        min-width: 12px; min-height: 12px;
        max-width: 18px; max-height: 18px;
        border-radius: 9999px;
        background: var(--warning-color, #f59e0b);
        color: #1a1a1a;
        display: flex; align-items: center; justify-content: center;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        font-weight: 700; font-size: 10px; line-height: 1;
        box-shadow: 0 0 0 2px var(--surface-primary, #0a0a0a), 0 1px 3px rgba(0,0,0,0.4);
        pointer-events: none;
        z-index: 3;
      }
      /* In minimal-ui / icon-only modes the circle background is transparent;
         shift the badge into the icon's bounding box so it still reads as
         attached to the entity. */
      .light.icon-only .light-status-badge,
      .light.minimal-ui .light-status-badge { top: 0; right: 0; }

      .selection-box {
        position: absolute; border: 1.5px solid color-mix(in srgb, var(--accent-primary) 50%, transparent); background: color-mix(in srgb, var(--accent-primary) 8%, transparent);
        border-radius: 8px; pointer-events: none; backdrop-filter: blur(2px);
      }

      .selection-box.lasso-selection { border:0; background:none; backdrop-filter:none; border-radius:0; }
      .lasso-selection svg { display:block; pointer-events:none; overflow:hidden; }
      /* ---------- Canvas elements (links, sensors, templates) ---------- */
      .canvas-element {
        position: absolute;
        transform: translate(-50%, -50%);
        z-index: 2;
        cursor: pointer;
        user-select: none;
        -webkit-user-select: none;
        transition: opacity 200ms ease, filter 200ms ease;
      }
      /* Don't dim canvas elements when lights are selected */
      .canvas.has-selection .canvas-element { filter: none; }
      .canvas-element.dragging { cursor: grabbing; z-index: 6; }

      /* Link type */
      .canvas-element-link {
        display: flex; flex-direction: column; align-items: center; gap: 4px;
      }
      .canvas-element-link .ce-icon-wrap {
        display: flex; align-items: center; justify-content: center;
        border-radius: 50%;
        background: rgba(255,255,255,0.08);
        border: 1px solid rgba(255,255,255,0.15);
        transition: background 200ms ease, border-color 200ms ease, box-shadow 200ms ease;
      }
      .canvas-element-link:hover .ce-icon-wrap,
      .canvas-element-link:active .ce-icon-wrap {
        background: rgba(255,255,255,0.15);
        border-color: rgba(255,255,255,0.3);
        box-shadow: 0 0 8px rgba(255,255,255,0.1);
      }
      .canvas-element-link:active .ce-icon-wrap {
        transform: scale(0.95);
      }
      .canvas-element-link .ce-icon-wrap ha-icon {
        --mdc-icon-size: 60%;
        color: var(--ce-color, #ffffff);
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .canvas-element-link .ce-label {
        font-size: 11px; font-weight: 600; color: var(--ce-color, rgba(255,255,255,0.85));
        white-space: nowrap; pointer-events: none;
        text-shadow: 0 1px 3px rgba(0,0,0,0.8);
        opacity: 0; transition: opacity 200ms ease;
      }
      .canvas-element-link:hover .ce-label { opacity: 1; }

      /* Sensor type */
      .canvas-element-sensor {
        display: flex; align-items: center; gap: 6px;
        padding: 4px 10px;
        border-radius: 8px;
        background: rgba(0,0,0,0.25);
        backdrop-filter: blur(4px);
        border: 1px solid rgba(255,255,255,0.06);
        transition: background 200ms ease;
      }
      .canvas-element-sensor:hover {
        background: rgba(0,0,0,0.4);
      }
      .canvas-element-sensor ha-icon {
        --mdc-icon-size: 18px;
        color: var(--ce-color, rgba(255,255,255,0.7));
        flex-shrink: 0;
        display: flex;
        align-items: center;
      }
      .canvas-element-sensor .ce-value {
        font-size: var(--ce-font-size, 14px);
        font-weight: var(--ce-font-weight, 600);
        color: var(--ce-color, #ffffff);
        white-space: nowrap;
        text-shadow: var(--ce-text-shadow, 0 1px 2px rgba(0,0,0,0.6));
        line-height: 1.2;
      }
      .canvas-element-sensor .ce-label {
        position: absolute; top: calc(100% + 4px); left: 50%; transform: translateX(-50%);
        font-size: 10px; color: var(--ce-color, rgba(255,255,255,0.6));
        white-space: nowrap; pointer-events: none;
        text-shadow: 0 1px 3px rgba(0,0,0,0.8);
        opacity: 0; transition: opacity 200ms ease;
      }
      .canvas-element-sensor:hover .ce-label { opacity: 1; }

      /* Template type */
      .canvas-element-template {
        display: flex; align-items: center; gap: 6px;
        padding: 3px 8px;
        border-radius: 6px;
      }
      .canvas-element-template ha-icon {
        --mdc-icon-size: 18px;
        color: var(--ce-color, rgba(255,255,255,0.7));
        flex-shrink: 0;
        display: flex;
        align-items: center;
      }
      .canvas-element-template .ce-value {
        font-size: var(--ce-font-size, 14px);
        font-weight: var(--ce-font-weight, normal);
        color: var(--ce-color, #ffffff);
        white-space: pre-wrap;
        text-shadow: var(--ce-text-shadow, 0 1px 2px rgba(0,0,0,0.6));
        line-height: 1.3;
      }
      .canvas-element-template .ce-label {
        position: absolute; top: calc(100% + 4px); left: 50%; transform: translateX(-50%);
        font-size: 10px; color: var(--ce-color, rgba(255,255,255,0.6));
        white-space: nowrap; pointer-events: none;
        text-shadow: 0 1px 3px rgba(0,0,0,0.8);
        opacity: 0; transition: opacity 200ms ease;
      }
      .canvas-element-template:hover .ce-label { opacity: 1; }

      /* No-background variants */
      .canvas-element-link.no-background .ce-icon-wrap {
        background: transparent;
        border-color: transparent;
        box-shadow: none;
      }
      .canvas-element-link.no-background:hover .ce-icon-wrap,
      .canvas-element-link.no-background:active .ce-icon-wrap {
        background: rgba(255,255,255,0.08);
        border-color: transparent;
        box-shadow: none;
      }
      .canvas-element-sensor.no-background {
        background: transparent;
        backdrop-filter: none;
        -webkit-backdrop-filter: none;
        border-color: transparent;
        padding: 2px 4px;
      }
      .canvas-element-sensor.no-background:hover {
        background: rgba(0,0,0,0.15);
      }

      .controls-floating {
        position: absolute; bottom: 20px; left: 50%; transform: translateX(-50%);
        background: var(--controls-bg, rgba(20,20,20,0.95)); backdrop-filter: var(--controls-backdrop, blur(16px) saturate(160%));
        border: 1px solid var(--border-medium); border-radius: var(--radius-lg, 12px); padding: 16px 20px;
        display: grid; grid-template-columns: auto 1fr; grid-template-rows: 1fr auto;
        gap: 12px 20px; align-items: center; box-shadow: var(--shadow-md);
        opacity: 0; pointer-events: none; transition: opacity var(--transition-base);
        z-index: 50;
      }
      .controls-floating.visible { opacity: 1; pointer-events: auto; }
      .controls-floating.selection-in-progress { visibility:hidden; opacity:0; pointer-events:none; transition:none; }
      .controls-floating.draggable { padding-top:26px; max-width:100%; max-height:100%; overflow:auto; }
      .controls-floating.floating-moved { right:auto; bottom:auto; transform:none; max-width:100%; max-height:100%; overflow:auto; }
      .floating-drag-handle { position:absolute; top:0; left:50%; transform:translateX(-50%); width:64px; height:24px; display:flex; align-items:center; justify-content:center; color:var(--text-secondary); background:transparent; border:0; cursor:grab; touch-action:none; padding:0; }
      .floating-drag-handle:active { cursor:grabbing; }
      .floating-drag-handle:focus-visible { outline:2px solid var(--accent-primary); border-radius:6px; }

      .controls-below {
        padding: 20px; border-top: 1px solid var(--border-subtle); background: var(--controls-below-bg, var(--surface-secondary));
        backdrop-filter: var(--controls-below-backdrop, none);
        display: none;
        grid-template-columns: auto 1fr; grid-template-rows: 1fr auto;
        gap: 12px 24px; align-items: center; justify-content: center;
      }
      .controls-below.visible { display: grid; }

      .color-wheel-mini {
        width: 128px; height: 128px; border-radius: 9999px; cursor: pointer;
        border: 2px solid var(--border-subtle); box-shadow: var(--shadow-sm); flex-shrink: 0;
        grid-column: 1; grid-row: 1 / 3; align-self: start;
      }
      /* H7: capability gating — keep the layout slot occupied so selection
         changes don't reflow, but visually mute and block interaction when
         no controlled light supports the relevant control. */
      .color-wheel-mini.disabled {
        opacity: 0.35; cursor: not-allowed; pointer-events: none;
        filter: grayscale(0.7);
      }
      .slider:disabled { opacity: 0.4; cursor: not-allowed; }
      .controls-floating.no-rgb-support .presets-area .color-preset,
      .controls-below.no-rgb-support .presets-area .color-preset {
        opacity: 0.35; pointer-events: none;
      }
      .controls-floating.no-temp-support .presets-area .temp-preset,
      .controls-below.no-temp-support .presets-area .temp-preset {
        opacity: 0.35; pointer-events: none;
      }

      /* Row 2 of the controls: [power toggle] | [wrapping presets]. The
         separator and the (empty) presets area collapse when there are no
         presets, leaving just the power toggle. */
      .presets-row {
        grid-column: 2; grid-row: 2;
        display: flex; align-items: center; gap: 6px; min-width: 0;
      }
      .preset-bank { display: contents; }
      .group-preset-area { grid-column:1/-1; grid-row:3; order:4; flex:1 1 100%; min-width:0; width:100%; contain:inline-size; display:flex; flex-direction:column; gap:8px; border-top:1px solid var(--border-subtle); padding-top:9px; }
      @media (max-width:768px) { .controls-below.mobile-centered .group-preset-area { grid-row:auto; } }
      .group-preset-area[hidden],.group-preset-area [hidden] { display:none!important; }
      .scenes-only > :not(.group-preset-area) { display:none!important; }
      .scenes-only .group-preset-area { border-top:0; padding-top:0; }
      .controls-below.scenes-only.visible,.controls-floating.scenes-only.visible { display:block; padding:12px 16px 10px; }
      .scene-strip-header { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:2px 10px; min-height:36px; }
      .scene-strip-title { color:var(--text-primary); font-size:13px; font-weight:600; letter-spacing:-.01em; }
      .scene-tools { display:flex; flex-wrap:wrap; align-items:center; justify-content:flex-end; gap:5px; margin-left:auto; }
      .scene-tool,.group-preset-button { display:inline-flex; flex-direction:row; align-items:center; justify-content:center; gap:5px; padding:5px 9px; min-height:36px; max-width:100%; font:inherit; font-size:12px; font-weight:500; color:var(--text-primary); background:transparent; border:1px solid var(--border-subtle); border-radius:8px; cursor:pointer; overflow-wrap:anywhere; transition:background var(--transition-fast),border-color var(--transition-fast); }
      .scene-tool-save { background:var(--surface-tertiary); border-color:var(--border-medium); }
      .scene-tool svg { width:17px; height:17px; flex-shrink:0; }
      .scene-rail { display:flex; align-items:stretch; gap:8px; overflow-x:auto; overflow-y:hidden; min-width:0; width:100%; padding:2px 2px 6px; scroll-snap-type:x proximity; scrollbar-width:thin; overscroll-behavior-x:contain; touch-action:pan-x pan-y; }
      .scene-tile { position:relative; display:flex; flex-direction:column; align-items:stretch; text-align:left; gap:3px; flex:0 0 auto; width:auto; min-width:112px; max-width:200px; padding:5px 5px 7px; scroll-snap-align:start; font:inherit; color:var(--text-primary); background:var(--surface-tertiary); border:1px solid var(--border-subtle); border-radius:10px; cursor:pointer; transition:background var(--transition-fast),border-color var(--transition-fast); }
      .scene-tile-art { display:block; position:relative; width:100%; min-width:0; }
      .scene-swatch { position:relative; display:flex; align-items:stretch; height:36px; width:100%; border-radius:6px; overflow:hidden; background:var(--surface-primary); box-shadow:inset 0 0 0 1px var(--border-subtle); }
      .scene-band { display:block; min-width:3px; height:100%; }
      .scene-band-off { background:repeating-linear-gradient(135deg,#30343c 0px,#30343c 5px,#24272e 5px,#24272e 10px); }
      .scene-band-unknown { background:linear-gradient(135deg,#9a9da5,#74777f); }
      .scene-off-label { position:absolute; inset:0; display:grid; place-items:center; font-size:11px; color:#e6e6e6; }
      .scene-swatch-unavailable { align-items:center; justify-content:center; gap:5px; font-size:10px; color:var(--text-secondary); background:var(--surface-secondary); }
      .scene-swatch-unavailable svg { width:18px; height:18px; flex-shrink:0; }
      .scene-tile-name { display:block; padding:1px 3px 0; font-size:12px; font-weight:600; line-height:16px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .scene-tile-detail { display:block; padding:0 3px; color:var(--text-secondary); font-size:10px; line-height:13px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .scene-saved-mark { position:absolute; top:4px; left:4px; width:18px; height:18px; border-radius:50%; display:grid; place-items:center; background:rgba(0,0,0,.55); color:#fff; box-shadow:0 0 0 1px rgba(255,255,255,.28); }
      .scene-saved-mark svg { width:10px; height:10px; }
      .scene-feedback { position:absolute; top:4px; right:4px; width:18px; height:18px; border-radius:50%; display:grid; place-items:center; background:#15261f; color:#dcfce7; font-size:13px; font-weight:700; box-shadow:0 0 0 1px #ffffff50; }
      .scene-spinner { border:2px solid #ffffff55; border-top-color:white; animation:scene-spin .7s linear infinite; }
      @keyframes scene-spin { to{ transform:rotate(360deg); } }
      .scene-scripts { display:flex; flex-wrap:wrap; gap:6px; }
      .scene-tool:disabled,.group-preset-button:disabled,.scene-tile:disabled { opacity:.45; cursor:not-allowed; }
      .scene-tile[aria-busy="true"] { cursor:progress; }
      .scene-tile:not(:disabled):hover,.scene-tool:not(:disabled):hover,.group-preset-button:not(:disabled):hover { background:var(--surface-elevated); border-color:var(--border-medium); }
      .scene-tile:focus-visible,.scene-tool:focus-visible,.group-preset-button:focus-visible,.scene-rail:focus-visible { outline:2px solid var(--accent-primary); outline-offset:1px; }
      .scene-tile:not(:disabled):active,.scene-tool:not(:disabled):active { border-color:var(--accent-primary); }
      .controls-floating { max-width:calc(100% - 16px); max-height:calc(100% - 12px); overflow:auto; }
      .controls-floating .slider-group { min-width:min(240px,100%); }
      /* Compact floating controls: the panel sits on the plan, so every pixel
         it takes hides part of it. Scene tiles become one-line chips. */
      .controls-floating.compact .group-preset-area { gap:6px; padding-top:8px; }
      .controls-floating.compact .scene-tile { display:grid; grid-template-columns:28px auto; grid-template-rows:auto auto; column-gap:7px; row-gap:0; align-items:center; min-width:0; max-width:190px; padding:4px 9px 4px 4px; }
      .controls-floating.compact .scene-tile-art { grid-row:1/3; width:28px; }
      .controls-floating.compact .scene-swatch { height:28px; }
      .controls-floating.compact .scene-swatch-unavailable span,.controls-floating.compact .scene-off-label { display:none; }
      .controls-floating.compact .scene-tile-name,.controls-floating.compact .scene-tile-detail { padding:0; }
      .controls-floating.compact .scene-saved-mark { top:-3px; left:-3px; width:13px; height:13px; }
      .controls-floating.compact .scene-saved-mark svg { width:7px; height:7px; }
      .controls-floating.compact .scene-feedback { top:5px; right:5px; }
      .controls-floating.compact .scene-rail { padding-bottom:4px; }
      @media (min-width:769px) {
        .controls-floating.compact { padding:10px 14px; gap:8px 14px; }
        .controls-floating.compact .color-wheel-mini { width:96px; height:96px; }
        .controls-floating.compact .slider-group { min-width:min(200px,100%); gap:6px; }
        .controls-floating.compact .slider-value { min-width:46px; font-size:12px; }
        .controls-floating.compact .history-btn { width:38px; height:38px; }
        .controls-floating.compact .history-btn::before { inset:2px; }
        .controls-floating.compact .presets-row { gap:4px; }
      }
      @media (min-width:769px) and (pointer:fine) {
        .controls-floating.compact .scene-tool { min-height:30px; padding:3px 8px; }
        .controls-floating.compact .scene-strip-header { min-height:30px; }
      }
      @media (pointer:coarse) { .scene-tool,.group-preset-button { min-height:44px; } .scene-strip-header { min-height:44px; } }
      .scenes-only .scene-strip-header { min-height:0; }
      @media (prefers-reduced-motion:reduce) { .scene-spinner { animation:none; } }
      .scene-modal { box-sizing:border-box; margin:auto; width:min(420px,calc(100vw - 32px)); max-height:calc(100dvh - 32px); overflow:auto; padding:20px; color:var(--text-primary); background:var(--surface-primary); border:1px solid var(--border-medium); border-radius:16px; box-shadow:0 20px 60px #0005; font:inherit; }
      .scene-modal::backdrop { background:rgba(0,0,0,.52); }
      .scene-modal-form { display:flex; flex-direction:column; gap:12px; margin:0; }
      .scene-modal-heading { display:flex; align-items:center; justify-content:space-between; gap:12px; }
      .scene-modal-heading h3 { margin:0; font-size:19px; line-height:1.35; font-weight:650; }
      .scene-modal .scene-swatch { height:56px; border-radius:10px; }
      .scene-modal p { margin:0; font-size:13px; line-height:1.55; color:var(--text-secondary); }
      .scene-modal label { font-size:12px; font-weight:600; }
      .scene-modal input { width:100%; box-sizing:border-box; min-height:44px; border:1px solid var(--border-medium); border-radius:8px; background:var(--surface-secondary); color:inherit; padding:10px 12px; font:inherit; }
      .scene-modal input:focus-visible { outline:2px solid var(--accent-primary); outline-offset:1px; }
      .scene-modal-actions { display:flex; justify-content:flex-end; align-items:center; gap:8px; margin-top:4px; }
      .scene-modal-actions button,.scene-modal-close { color:inherit; background:var(--surface-tertiary); border:1px solid var(--border-medium); border-radius:9px; min-height:44px; padding:8px 14px; font:inherit; cursor:pointer; }
      .scene-modal-close { width:36px; min-height:36px; padding:0; font-size:22px; background:transparent; border:0; }
      .scene-modal-actions .scene-primary { background:var(--accent-primary); color:var(--surface-primary); border-color:transparent; font-weight:600; }
      .scene-modal-actions button:disabled { opacity:.45; cursor:not-allowed; }
      .palette-modal { width:min(500px,calc(100vw - 32px)); }
      .palette-gallery { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px; }
      .palette-gallery .palette-tile { width:100%; min-width:0; padding:7px 7px 10px; border-radius:12px; }
      .palette-gallery .scene-swatch { height:48px; border-radius:8px; }
      .palette-gallery .scene-tile-name { font-size:13px; line-height:18px; padding-top:5px; }
      .presets-area {
        display: flex; flex-wrap: wrap; gap: 0; align-items: center; min-width: 0;
        margin-left: -4px; /* Align visual preset circles with slider left edge */
      }
      .presets-row:not(.has-presets) .power-separator,
      .presets-row:not(.has-presets) .presets-area,
      .presets-row > .power-separator:first-child { display: none; } /* no toggle → nothing to separate */

      /* Undo / redo: permanent, right-aligned, 44px hit area around a 36px
         circle so they match the power toggle visually but meet touch
         guidelines. Disabled = 38% opacity, still rendered so the strip never
         shifts and the buttons keep a fixed place in muscle memory. */
      .history-group { position: relative; display: flex; align-items: center; gap: 0; margin-left: auto; flex-shrink: 0; }
      .history-btn {
        position: relative; width: 44px; height: 44px; padding: 0; border: 0; background: transparent;
        color: var(--text-primary); cursor: pointer; border-radius: 9999px;
        display: inline-flex; align-items: center; justify-content: center; --mdc-icon-size: 20px;
        transition: opacity var(--transition-fast), transform var(--transition-fast);
      }
      .history-btn::before {
        content: ''; position: absolute; inset: 4px; border-radius: 9999px;
        background: var(--surface-elevated); border: 1.5px solid var(--border-medium);
        transition: border-color var(--transition-fast);
      }
      .history-btn ha-icon { position: relative; display: flex; }
      .history-btn:hover::before { border-color: var(--text-secondary); }
      .history-btn:active { transform: scale(0.92); }
      .history-btn:focus-visible { outline: 2px solid var(--accent-primary); outline-offset: -3px; }
      .history-btn.disabled { opacity: 0.38; pointer-events: none; }
      .history-btn.pulse { animation: history-pulse 420ms ease-out; }
      @keyframes history-pulse { 0% { transform: scale(1); } 45% { transform: scale(1.12); } 100% { transform: scale(1); } }
      /* Floats above the buttons so it never changes the row's layout. */
      .history-hint {
        position: absolute; right: calc(100% + 2px); top: 50%; transform: translateY(-50%);
        font-size: 12px; color: var(--text-secondary); white-space: nowrap;
        opacity: 0; transition: opacity 300ms ease; pointer-events: none;
      }
      .history-hint.visible { opacity: 1; }
      @media (prefers-reduced-motion: reduce) { .history-btn.pulse { animation: none; } }

      .preset-separator {
        width: 1px; height: 20px; background: rgba(255,255,255,0.12);
        margin: 0 3px; flex-shrink: 0; align-self: center;
      }
      .color-preset {
        width: 36px; height: 36px; border-radius: 9999px; cursor: pointer;
        flex-shrink: 0; position: relative; background: transparent !important;
        /* Stable hit area - visual is rendered via ::after */
      }
      .color-preset::after {
        content: ''; position: absolute; inset: 4px; border-radius: 9999px;
        background: var(--preset-color); border: 2px solid rgba(255,255,255,0.15);
        box-shadow: var(--shadow-sm);
        transition: transform var(--transition-fast), border-color var(--transition-fast), box-shadow var(--transition-fast);
      }
      .color-preset:hover::after { transform: scale(1.15); border-color: rgba(255,255,255,0.5); box-shadow: 0 0 8px rgba(255,255,255,0.2); }
      .color-preset:active::after { transform: scale(0.92); }
      .color-preset.active::after { box-shadow: 0 0 0 2px rgba(255,255,255,0.5); }
      .color-preset.active:hover::after { box-shadow: 0 0 0 2px rgba(255,255,255,0.5), 0 0 8px rgba(255,255,255,0.2); }

      .temp-preset {
        width: 36px; height: 36px; border-radius: 9999px; cursor: pointer;
        flex-shrink: 0; position: relative; background: transparent !important;
      }
      .temp-preset::after {
        content: ''; position: absolute; inset: 4px; border-radius: 9999px;
        background: var(--preset-color); border: 2px solid rgba(255,255,255,0.15);
        box-shadow: var(--shadow-sm);
        transition: transform var(--transition-fast), border-color var(--transition-fast), box-shadow var(--transition-fast);
      }
      .temp-preset:hover::after { transform: scale(1.15); border-color: rgba(255,255,255,0.5); box-shadow: 0 0 8px rgba(255,255,255,0.2); }
      .temp-preset:active::after { transform: scale(0.92); }
      .temp-preset.active::after { box-shadow: 0 0 0 2px rgba(255,255,255,0.5); }
      .temp-preset.active:hover::after { box-shadow: 0 0 0 2px rgba(255,255,255,0.5), 0 0 8px rgba(255,255,255,0.2); }
      .temp-preset .temp-label {
        position: absolute; top: calc(100% + 2px); left: 50%; transform: translateX(-50%);
        font-size: 9px; color: var(--text-tertiary); white-space: nowrap; pointer-events: none;
        opacity: 0; transition: opacity var(--transition-fast);
      }
      .temp-preset:hover .temp-label { opacity: 1; }

      .effect-preset {
        width: 36px; height: 36px; border-radius: 9999px; cursor: pointer;
        flex-shrink: 0; position: relative; background: transparent !important;
        display: flex; align-items: center; justify-content: center;
      }
      .effect-preset::after {
        content: ''; position: absolute; inset: 4px; border-radius: 9999px;
        background: var(--surface-elevated); border: 2px solid var(--border-medium);
        box-shadow: var(--shadow-sm);
        transition: transform var(--transition-fast), border-color var(--transition-fast), box-shadow var(--transition-fast);
      }
      .effect-preset:hover::after { transform: scale(1.15); border-color: var(--text-secondary); }
      .effect-preset:active::after { transform: scale(0.92); }
      .effect-preset.active::after { border-color: var(--text-primary); box-shadow: 0 0 0 2px color-mix(in srgb, var(--text-primary) 35%, transparent); }
      .effect-preset ha-icon {
        position: relative; z-index: 1;
        --mdc-icon-size: 18px; color: var(--text-secondary);
        pointer-events: none;
      }
      .effect-preset.active ha-icon { color: var(--text-primary); }
      .effect-preset .effect-label {
        position: absolute; top: calc(100% + 2px); left: 50%; transform: translateX(-50%);
        font-size: 9px; color: var(--text-tertiary); white-space: nowrap; pointer-events: none;
        opacity: 0; transition: opacity var(--transition-fast);
      }
      .effect-preset:hover .effect-label { opacity: 1; }

      .slider-group { display:flex; flex-direction:column; gap:10px; min-width: 240px; grid-column: 2; grid-row: 1; }
      .slider-row { display:flex; align-items:center; gap:8px; width:100%; padding: 2px 0; }

      /* Power toggle: group on/off for the controlled lights. Anchors the
         presets row (beside the wheel on mobile, under the sliders on
         desktop) so the sliders keep their full width. Filled = all on
         (press turns off); accent outline = mixed (press turns the rest
         on); neutral = all off. */
      .power-toggle {
        flex-shrink: 0; width: 36px; height: 36px; border-radius: 9999px; padding: 0;
        display: inline-flex; align-items: center; justify-content: center;
        background: var(--surface-elevated); color: var(--text-secondary);
        border: 1.5px solid var(--border-medium); cursor: pointer;
        --mdc-icon-size: 20px;
        transition: background var(--transition-fast), color var(--transition-fast),
          border-color var(--transition-fast), transform var(--transition-fast), box-shadow var(--transition-fast);
      }
      .power-toggle ha-icon { display: flex; }
      .power-toggle:hover { transform: scale(1.06); border-color: var(--text-secondary); }
      .power-toggle:active { transform: scale(0.94); }
      .power-toggle.mixed { color: var(--accent-primary); border-color: var(--accent-primary); }
      .power-toggle.on { background: var(--accent-primary); color: #fff; border-color: transparent; box-shadow: var(--shadow-sm); }
      .power-toggle.on:hover { border-color: transparent; filter: brightness(1.08); }
      .power-toggle:disabled { opacity: 0.35; cursor: not-allowed; transform: none; filter: none; }
      .power-toggle:focus { outline: none; }
      .power-toggle:focus-visible {
        box-shadow: 0 0 0 2px var(--accent-primary, #6366f1), 0 0 0 4px color-mix(in srgb, var(--accent-primary) 35%, transparent);
      }

      .slider {
        flex:1; -webkit-appearance:none; appearance:none;
        --slider-height: 24px;
        --slider-thumb-size: 26px;
        --slider-track-radius: 9999px;
        --slider-percent: 50%;
        --slider-ratio: 0.5;
        --slider-fill: var(--accent-primary);
        height: var(--slider-height);
        border-radius: var(--slider-track-radius);
        background:
          linear-gradient(to right, var(--slider-fill) 0%, var(--slider-fill) 100%),
          linear-gradient(to right, var(--slider-track, var(--surface-tertiary)) 0%, var(--slider-track, var(--surface-tertiary)) 100%);
        background-size:
          calc((100% - var(--slider-thumb-size)) * var(--slider-ratio) + (var(--slider-thumb-size) / 2)) 100%,
          100% 100%;
        background-repeat: no-repeat, no-repeat;
        background-position: left center, left center;
        outline:none; position:relative; cursor:pointer;
        box-shadow: inset 0 1px 0 rgba(255,255,255,0.05), inset 0 -1px 0 rgba(0,0,0,0.12), var(--shadow-sm);
      }
      .slider.temperature {
        background:
          linear-gradient(to right,
            rgba(255,255,255,0.18) 0%,
            rgba(255,255,255,0.18) 100%),
          linear-gradient(to right,
            #ff9944 0%,
            #ffd480 30%,
            #ffffff 50%,
            #87ceeb 70%,
            #4d9fff 100%),
          linear-gradient(to right, var(--slider-track, var(--surface-tertiary)) 0%, var(--slider-track, var(--surface-tertiary)) 100%);
        background-size:
          calc((100% - var(--slider-thumb-size)) * var(--slider-ratio) + (var(--slider-thumb-size) / 2)) 100%,
          100% 100%,
          100% 100%;
        background-repeat: no-repeat, no-repeat, no-repeat;
        background-position: left center, left center, left center;
      }
      .slider::-webkit-slider-thumb {
        -webkit-appearance:none; width:var(--slider-thumb-size); height:var(--slider-thumb-size); border-radius:9999px;
        background: var(--text-primary); border:3px solid var(--surface-primary); box-shadow: 0 3px 10px rgba(0,0,0,0.35);
        transition: transform var(--transition-fast), box-shadow var(--transition-fast);
        transform: scale(1.05);
        margin-top: 0;
      }
      .slider::-webkit-slider-thumb:hover { transform: scale(1.05); box-shadow: 0 3px 10px rgba(0,0,0,0.35); }
      .slider::-moz-range-thumb {
        width:var(--slider-thumb-size); height:var(--slider-thumb-size); border-radius:9999px; background: var(--text-primary);
        border:3px solid var(--surface-primary); box-shadow: 0 3px 10px rgba(0,0,0,0.35);
        transition: transform var(--transition-fast), box-shadow var(--transition-fast);
        transform: scale(1.05);
      }
      .slider::-moz-range-thumb:hover { transform: scale(1.05); box-shadow: 0 3px 10px rgba(0,0,0,0.35); }
      .slider::-moz-range-track {
        height: 100%;
        border-radius: var(--slider-track-radius);
        background: var(--slider-track);
        border: none;
      }
      .slider-value { font-size: 13px; color: var(--text-secondary); min-width: 56px; text-align:right; font-weight: 700; letter-spacing: 0.01em; align-self:center; }

      .modal-overlay {
        position: fixed; inset: 0; background: rgba(0,0,0,0.8); backdrop-filter: blur(8px);
        display:none; align-items:center; justify-content:center; z-index:1000; padding:16px;
      }
      .modal-overlay.visible { display:flex; }
      .modal {
        background: var(--surface-secondary); border:1px solid var(--border-medium); border-radius:12px; padding:20px; max-width: 700px; width:100%; max-height: 80vh; overflow:auto; box-shadow: var(--shadow-md);
      }
      .modal-header { display:flex; justify-content:space-between; align-items:center; margin-bottom:12px; }
      .modal-title { font-size:18px; font-weight:600; color: var(--text-primary); letter-spacing: -0.01em; }
      .modal-close {
        width: 32px; height:32px; border:none; background:transparent; color: var(--text-tertiary);
        border-radius:8px; cursor:pointer; font-size:24px; display:flex; align-items:center; justify-content:center;
        transition: background var(--transition-fast), color var(--transition-fast), transform var(--transition-fast);
      }
      .modal-close:hover { background: var(--surface-tertiary); color: var(--text-secondary); }
      .modal-close:active { transform: scale(0.96); }
      .yaml-output {
        background: var(--surface-primary); border:1px solid var(--border-subtle); border-radius: 8px; padding: 12px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
        font-size: 12px; line-height: 1.6; color: var(--text-primary); white-space: pre; overflow-x: auto; user-select: all;
      }
      .modal-hint { margin-top: 8px; font-size:12px; color: var(--text-tertiary); text-align:center; }

      @media (max-width: 768px) {
        .controls-floating {
          display: flex; flex-wrap: wrap; justify-content: center;
          gap: 12px;
          left: 16px; right: 16px; width: auto; transform: none;
        }
        .controls-floating.visible, .controls-below.mobile-compact.visible {
          display: flex; flex-wrap: wrap; justify-content: center;
          gap: 12px;
        }
        .light { --light-size: ${Math.min(this._config.light_size, 50)}px; }
        .controls-floating .color-wheel-mini,
        .controls-below.mobile-compact .color-wheel-mini { order: 1; flex-shrink: 0; align-self: start; }
        .controls-floating .presets-row,
        .controls-below.mobile-compact .presets-row {
          order: 2; flex: 0 1 auto; align-self: center;
          max-width: calc(100% - 140px); /* 128px wheel + 12px gap */
          justify-content: center;
        }
        /* Phones: the action row is mirrored and anchored to the panel's right
           edge. Row 1: power, then undo/redo, ending at the right edge. Rows
           2+: colour dots hang from the right edge (first preset rightmost),
           effect/mode buttons continue leftwards after the separator. Growth
           is always towards the wheel, so a selection adding effects never
           moves anything already placed, and the rail never moves. */
        .controls-floating .presets-row,
        .controls-below.mobile-compact .presets-row {
          position: static; flex: 1 1 auto; flex-direction: row-reverse; flex-wrap: wrap;
          justify-content: flex-start; align-content: start; row-gap: 8px; align-self: start; min-height: 128px;
        }
        .controls-floating .presets-area,
        .controls-below.mobile-compact .presets-area { display: contents; }
        .controls-floating .history-group,
        .controls-below.mobile-compact .history-group { order: -2; margin: 0; }
        .controls-floating .history-separator,
        .controls-below.mobile-compact .history-separator { display: block; margin: 0 6px 0 2px; }
        .controls-floating .history-btn,
        .controls-below.mobile-compact .history-btn { margin: -4px 0; }
        .controls-floating .power-toggle,
        .controls-below.mobile-compact .power-toggle { order: -1; flex: 0 0 auto; }
        /* The power separator becomes the line break after row 1. */
        .controls-floating .presets-row.has-presets .power-separator,
        .controls-below.mobile-compact .presets-row.has-presets .power-separator { display: block; flex-basis: 100%; height: 0; margin: 0; background: none; }
        /* Sits in the panel's top padding, right-aligned above the rail. */
        .controls-floating .history-hint,
        .controls-below.mobile-compact .history-hint {
          left: auto; right: 4px; bottom: calc(100% - 3px); top: auto; transform: none;
          font-size: 11px; line-height: 14px; padding: 1px 8px; border-radius: 8px; background: var(--surface-elevated);
          border: 1px solid var(--border-subtle); z-index: 2;
        }
        .controls-floating .slider-group,
        .controls-below.mobile-compact .slider-group { order: 3; flex: 1 1 100%; min-width: 0; }
        .controls-below.mobile-compact:not(.has-history):not(.has-power) .presets-row:not(.has-presets),
        .controls-below.mobile-compact:not(.has-history):not(.has-power) .presets-row .power-separator {
          display: none;
        }
        /* Phone: central wheel, full-width sliders, independent preset banks. */

        .controls-below.mobile-centered.visible {
          position: relative;
          display: grid;
          grid-template-columns: minmax(0, 1fr) 128px minmax(0, 1fr);
          grid-template-rows: 128px auto;
          gap: 16px 12px;
          padding: 20px;
        }
        .controls-below.mobile-centered .presets-row {
          display: contents;
        }
        .controls-below.mobile-centered .color-wheel-mini {
          grid-column: 2;
          grid-row: 1;
          order: 0;
        }
        .controls-below.mobile-centered .power-toggle {
          grid-column: 1;
          grid-row: 1;
          align-self: center;
          justify-self: center;
          order: 0;
        }
        .controls-below.mobile-centered .history-group {
          grid-column: 3;
          grid-row: 1;
          align-self: center;
          justify-self: center;
          flex-direction: row;
          order: 0;
          margin: 0;
          gap: 0;
        }
        .controls-below.mobile-centered .history-btn {
          margin: 0;
        }
        .controls-below.mobile-centered .history-separator,.controls-below.mobile-centered .power-separator {
          display: none!important;
        }
        .controls-below.mobile-centered .slider-group {
          grid-column: 1/-1;
          grid-row: 2;
          min-width: 0;
          order: 0;
        }
        .controls-below.mobile-centered .presets-area {
          display: flex;
          grid-column: 1/-1;
          grid-row: 3;
          justify-content: center;
          gap: 4px;
          flex-wrap: wrap;
          margin: 0;
        }
        .controls-below.mobile-centered .presets-row:not(.has-presets) .presets-area {
          display: none;
        }
        .controls-below.mobile-centered .color-preset,.controls-below.mobile-centered .temp-preset,.controls-below.mobile-centered .effect-preset {
          width: 40px;
          height: 40px;
        }
        .controls-below.mobile-centered .color-preset::after,.controls-below.mobile-centered .temp-preset::after,.controls-below.mobile-centered .effect-preset::after {
          inset: 2px;
          border-color: var(--border-medium);
        }
        /* Keep the wheel centered whether the optional action buttons are enabled or not. */
        /* The hint overlays the wheel rail; it never participates in layout. */
        .controls-below.mobile-centered .history-hint {
          display: block;
          right: 0;
          left: auto;
          top: -26px;
          bottom: auto;
          transform: none;
          font-size: 11px;
          line-height: 14px;
          padding: 2px 6px;
          border: 1px solid var(--border-medium);
          border-radius: 8px;
          background: var(--surface-elevated);
          z-index: 2;
        }
        .controls-below.mobile-centered .presets-area {
          flex-direction: column;
          align-items: stretch;
          gap: 8px;
        }
        .controls-below.mobile-centered .preset-bank {
          display: flex;
          flex-wrap: wrap;
          gap: 4px;
          justify-content: center;
        }
        .controls-below.mobile-centered .preset-bank-live {
          justify-content: flex-start;
          border-top: 1px solid var(--border-medium);
          padding-top: 8px;
        }
        .controls-below.mobile-centered .presets-area .preset-separator {
          display: none!important;
        }
        .controls-below.mobile-centered .preset-bank-effects {
          padding-top: 4px;
        }
        .controls-below.mobile-centered .color-preset.active::after,.controls-below.mobile-centered .temp-preset.active::after {
          box-shadow: 0 0 0 2px var(--text-secondary);
        }
        .controls-below.mobile-centered .color-preset:hover::after,.controls-below.mobile-centered .temp-preset:hover::after {
          border-color: var(--text-secondary);
          box-shadow: var(--shadow-sm);
        }
        .controls-below.mobile-centered .power-toggle.on {
          color: var(--text-on-accent,var(--text-primary));
        }
        .controls-below.mobile-centered .slider {
          min-width: 0;
        }

      }

      /* Eight saved colors form a balanced 4 × 2 grid on the narrowest phones. */
      @media (max-width: 379px) {
        .controls-below.mobile-centered .preset-bank-saved:has(> :nth-child(8)) {
          display: grid;
          grid-template-columns: repeat(4, 40px);
          justify-content: center;
        }
      }


      /* The centered rail needs 88px on each side of the wheel. On narrow
         cards, put actions in their own row instead of stacking undo/redo
         vertically or shrinking their 44px touch targets. Container width,
         rather than screen width, also covers cards in a narrow dashboard column. */
      @media (max-width: 768px) {
        .canvas-wrapper { container-type: inline-size; container-name: spatial-controls; }
        @container spatial-controls (max-width: 367px) {
          .controls-below.mobile-centered.visible {
            grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
            grid-template-rows: 128px auto auto;
            gap: 12px;
          }
          .controls-below.mobile-centered .color-wheel-mini {
            grid-column: 1/-1; grid-row: 1; justify-self: center;
          }
          .controls-below.mobile-centered .power-toggle { grid-column: 1; grid-row: 2; justify-self: end; }
          .controls-below.mobile-centered .history-group { grid-column: 2; grid-row: 2; justify-self: start; }
          .controls-below.mobile-centered:not(.has-history) .power-toggle,
          .controls-below.mobile-centered:not(.has-power) .history-group {
            grid-column: 1/-1; justify-self: center;
          }
          .controls-below.mobile-centered .slider-group { grid-row: 3; }
          .controls-below.mobile-centered .presets-area { grid-row: 4; }
          .controls-below.mobile-centered:not(.has-history):not(.has-power).visible {
            grid-template-rows: 128px auto;
          }
          .controls-below.mobile-centered:not(.has-history):not(.has-power) .slider-group { grid-row: 2; }
          .controls-below.mobile-centered:not(.has-history):not(.has-power) .presets-area { grid-row: 3; }
        }
        @container spatial-controls (max-width: 335px) {
          .controls-below.mobile-compact.visible { padding: 12px; gap: 8px; }
          .controls-below.mobile-compact .presets-row { max-width: calc(100% - 136px); gap: 4px; }
          .controls-below.mobile-compact .history-separator { display: none; }
        }
        @container spatial-controls (max-width: 295px) {
          .controls-below.mobile-compact .presets-row {
            flex-basis: 100%; max-width: 100%; min-height: 0; justify-content: center;
          }
        }
      }

      .empty-state {
        position: absolute; inset: 0; display: flex; flex-direction: column;
        align-items: center; justify-content: center; gap: 12px; pointer-events: none;
      }
      .empty-state-icon { color: var(--text-tertiary); opacity: 0.5; }
      .empty-state-title { font-size: 16px; font-weight: 600; color: var(--text-secondary); }
      .empty-state-text { font-size: 13px; color: var(--text-tertiary); text-align: center; max-width: 280px; line-height: 1.5; }

      .modal-close:focus-visible { outline: 2px solid var(--accent-primary); outline-offset: 2px; }

      /* Large color wheel overlay */
      .color-wheel-overlay {
        position: fixed; inset: 0; background: rgba(0,0,0,0.88); backdrop-filter: blur(12px);
        display: none; flex-direction: column; align-items: center; justify-content: center;
        z-index: 1000; padding: 24px; gap: 20px;
      }
      .color-wheel-overlay.visible { display: flex; }
      .color-wheel-large-wrap {
        position: relative; display: flex; align-items: center; justify-content: center;
      }
      .color-wheel-large {
        width: min(75vmin, 380px); height: min(75vmin, 380px);
        border-radius: 9999px; cursor: crosshair;
        border: 3px solid rgba(255,255,255,0.15);
        box-shadow: 0 0 60px rgba(0,0,0,0.4), 0 0 0 1px rgba(255,255,255,0.05);
        touch-action: none;
      }
      .color-wheel-footer {
        display: flex; align-items: center; gap: 16px;
      }
      .color-wheel-preview-swatch {
        width: 44px; height: 44px; border-radius: 9999px;
        border: 2.5px solid rgba(255,255,255,0.25);
        box-shadow: var(--shadow-md); transition: background-color 60ms ease, border-color 200ms ease;
        background: var(--surface-tertiary);
      }
      .color-wheel-done-btn {
        padding: 10px 32px; border: 1px solid rgba(255,255,255,0.12);
        background: var(--surface-elevated); color: var(--text-primary);
        font-size: 14px; font-weight: 600; font-family: var(--font-sans);
        border-radius: var(--radius-lg); cursor: pointer;
        transition: background var(--transition-fast), transform var(--transition-fast);
      }
      .color-wheel-done-btn:hover { background: var(--surface-tertiary); }
      .color-wheel-done-btn:active { transform: scale(0.96); }
      .color-wheel-hint {
        font-size: 12px; color: var(--text-tertiary); text-align: center;
        pointer-events: none; margin-top: -8px;
      }
      /* Magnifier loupe */
      .color-wheel-magnifier {
        position: fixed; width: 110px; height: 110px; border-radius: 9999px;
        border: 3px solid #fff; box-shadow: 0 4px 24px rgba(0,0,0,0.7), 0 0 0 1px rgba(255,255,255,0.1);
        pointer-events: none; display: none; overflow: hidden; z-index: 1010;
        transition: border-color 60ms ease;
      }
      .color-wheel-magnifier.visible { display: block; }
      .color-wheel-magnifier canvas {
        width: 100%; height: 100%; border-radius: 9999px; display: block;
      }
      .color-wheel-magnifier-crosshair {
        position: absolute; inset: 0; pointer-events: none;
      }

      :host(.overlay-active) .light,
      :host(.overlay-active) .light.selected,
      :host(.overlay-active) .light.dragging,
      :host(.overlay-active) .light-label {
        z-index: 1;
      }

      /* User custom CSS */
      ${(this._config.custom_css || '').replace(/<\/style/gi, '<\\/style')}
    `;
  }

  _renderHeader() {
    return `
      <div class="header">
        <div class="title">${this._escapeHtml(this._config.title)}</div>
      </div>
    `;
  }

  _resolveEntityColor(entity_id, isOn, attributes) {
    const [domain] = entity_id.split('.');
    const override = this._config.color_overrides?.[entity_id];

    // Helper to extract override based on state
    const getOverride = (state) => {
      if (!override) return null;
      if (typeof override === 'string') return state === 'on' ? override : null;
      if (state === 'on') return override.state_on || override.on || null;
      return override.state_off || override.off || null;
    };

    if (domain === 'scene') {
      const ov = getOverride('on') || (typeof override === 'string' ? override : null);
      return ov || this._config.scene_color;
    }

    if (isOn) {
      const ov = getOverride('on');
      if (ov) return ov;

      if (domain === 'switch' || domain === 'input_boolean') return this._config.switch_on_color;
      if (domain === 'binary_sensor') return this._config.binary_sensor_on_color;

      if (attributes && attributes.rgb_color) {
        const [r, g, b] = attributes.rgb_color;
        return `rgb(${r}, ${g}, ${b})`;
      }
      return '#ffa500';
    } else {
      const ov = getOverride('off');
      if (ov) return ov;

      if (domain === 'switch' || domain === 'input_boolean') return this._config.switch_off_color;
      if (domain === 'binary_sensor') return this._config.binary_sensor_off_color;
      return 'transparent';
    }
  }

  _renderEmptyState() {
    return `
      <div class="empty-state">
        <div class="empty-state-icon">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M9 18h6"/>
            <path d="M10 22h4"/>
            <path d="M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/>
          </svg>
        </div>
        <div class="empty-state-title">No entities configured</div>
        <div class="empty-state-text">Edit this card to add light entities and start building your spatial layout.</div>
      </div>
    `;
  }

  _renderLightsHTML() {
    return this._config.entities.map(entity_id => {
      const pos = this._config.positions[entity_id] || { x: 50, y: 50 };
      const st = this._hass?.states[entity_id];
      if (!st) return '';

      const [domain] = entity_id.split('.');
      const isOn = st.state === 'on';
      const isUnavailable = st.state === 'unavailable' || st.state === 'unknown';
      const isSelected = this._selectedLights.has(entity_id);
      const label = this._generateLabel(entity_id);

      const color = this._resolveEntityColor(entity_id, isOn, st.attributes);

      // Determine if this light should be icon-only
      const isIconOnly = this._config.icon_only_overrides[entity_id] !== undefined
        ? this._config.icon_only_overrides[entity_id]
        : this._config.icon_only_mode;

      // Minimal UI mode (no circles except when selected)
      const isMinimalUI = this._config.minimal_ui;

      // Icon-only or minimal-ui mode always shows icons; otherwise respect show_entity_icons
      const iconData = (isIconOnly || isMinimalUI || this._config.show_entity_icons) ? this._getEntityIconData(entity_id) : null;
      const stateClass = (domain === 'scene' || isOn) ? 'on' : 'off';
      const iconOnlyClass = isMinimalUI ? 'minimal-ui' : (isIconOnly ? 'icon-only' : '');

      // Build inline styles
      let style = `left:${pos.x}%; top:${pos.y}%;`;

      // Per-light size override
      const lightSize = this._config.size_overrides[entity_id] || this._config.light_size;
      if (lightSize !== this._config.light_size) {
        style += `--light-size:${lightSize}px;`;
      }

      // Scale icon based on size
      const iconScale = lightSize / 56; // 56 is the default size
      if (iconScale !== 1) {
        style += `--icon-scale:${iconScale.toFixed(2)};`;
      }

      // Icon rotation/mirror transform
      const iconTransform = this._getIconTransform(entity_id);
      if (iconTransform) {
        style += `--icon-transform:${iconTransform};`;
      }

      // Set light color CSS variable for icon-only/minimal-ui modes
      if ((isIconOnly || isMinimalUI) && color !== 'transparent') {
        style += `--light-color:${color};`;
      } else if (!isIconOnly && !isMinimalUI) {
        if (color !== 'transparent') {
          style += `background:${color};--light-bg:${color};`;
        } else {
          // Omit background property entirely — let CSS gradient fallback handle it
        }
      }

      // Add glow element when glow is enabled (works in all modes)
      const entityGlow = this._getGlowConfig(entity_id);
      const glowHtml = entityGlow.enabled
        ? '<div class="light-glow"></div>'
        : '';

      // Halo element for icon-only / minimal-ui modes. Carries the colored
      // glow via `background-color` + `filter: blur` instead of routing
      // through `filter: drop-shadow(... var(--light-color) ...)` on the
      // icon, which iOS clips to the icon's bounding rectangle and caches
      // aggressively (the user-visible "rectangles restricting the
      // shadows"). A sibling div has its own bounds and uses `var()` only
      // in `background-color`, where mobile invalidates reliably.
      const haloHtml = (isIconOnly || isMinimalUI)
        ? '<div class="light-halo" aria-hidden="true"></div>'
        : '';

      // Apply per-entity style overrides
      const styleOverride = this._config.style_overrides[entity_id];
      if (styleOverride) {
        style += styleOverride + (styleOverride.endsWith(';') ? '' : ';');
      }

      const ariaLabel = this._buildLightAriaLabel(entity_id, st);
      const unavailableBadge = isUnavailable
        ? '<div class="light-status-badge" aria-hidden="true" title="Unavailable">?</div>'
        : '';

      return `
        <div class="light ${stateClass} ${isSelected ? 'selected' : ''} ${iconOnlyClass}${isUnavailable ? ' unavailable' : ''}${this._isGroupShaped(entity_id) ? ' is-group' : ''}"
             style="${style}"
             data-entity="${entity_id}"
             tabindex="0"
             role="button"
             aria-label="${this._escapeHtml(ariaLabel)}"
             aria-pressed="${isSelected}"
             aria-disabled="${isUnavailable ? 'true' : 'false'}">
          ${haloHtml}
          ${glowHtml}
          ${iconData ? this._renderIcon(iconData) : ''}
          ${label ? `<div class="light-label">${this._escapeHtml(label)}</div>` : ''}
          ${unavailableBadge}
        </div>
      `;
    }).join('');
  }

  _renderCanvasElementsHTML() {
    if (!this._config.canvas_elements || this._config.canvas_elements.length === 0) return '';
    return this._config.canvas_elements.map(el => {
      const pos = el.position;
      let style = `left:${pos.x}%; top:${pos.y}%;`;
      const cssVars = [];
      if (el.style.color) cssVars.push(`--ce-color:${el.style.color}`);
      if (el.style.font_size) cssVars.push(`--ce-font-size:${el.style.font_size}px`);
      if (el.style.font_weight) cssVars.push(`--ce-font-weight:${el.style.font_weight}`);
      if (el.style.opacity != null) style += `opacity:${el.style.opacity};`;
      if (el.style.background) style += `background:${el.style.background};`;
      if (el.style.border_radius) style += `border-radius:${el.style.border_radius};`;
      if (el.style.letter_spacing) style += `letter-spacing:${el.style.letter_spacing};`;
      if (el.style.text_shadow) cssVars.push(`--ce-text-shadow:${el.style.text_shadow}`);
      style += cssVars.join(';') + (cssVars.length ? ';' : '');

      if (el.type === 'link') {
        return this._renderCanvasLink(el, style);
      } else if (el.type === 'sensor') {
        return this._renderCanvasSensor(el, style);
      } else if (el.type === 'template') {
        return this._renderCanvasTemplate(el, style);
      }
      return '';
    }).join('');
  }

  _renderCanvasLink(el, style) {
    const sizeStyle = `width:${el.size}px; height:${el.size}px;`;
    const label = el.label ? `<div class="ce-label">${this._escapeHtml(el.label)}</div>` : '';
    const bgClass = el.show_background === false ? ' no-background' : '';
    return `
      <div class="canvas-element canvas-element-link${bgClass}"
           style="${style}"
           data-element-id="${el.id}"
           data-element-type="link"
           role="button"
           tabindex="0"
           aria-label="${this._escapeHtml(el.label || 'Link')}">
        <div class="ce-icon-wrap" style="${sizeStyle}">
          <ha-icon icon="${this._escapeHtml(el.icon)}"></ha-icon>
        </div>
        ${label}
      </div>
    `;
  }

  _renderCanvasSensor(el, style) {
    const st = this._hass?.states[el.entity];
    const value = st ? st.state : '—';
    const unit = el.suffix !== null ? el.suffix : (st?.attributes?.unit_of_measurement || '');
    const displayValue = `${el.prefix}${value}${unit}`;
    const icon = el.show_icon
      ? `<ha-icon icon="${this._escapeHtml(el.icon || st?.attributes?.icon || 'mdi:eye')}"></ha-icon>`
      : '';
    const label = el.label
      ? `<div class="ce-label">${this._escapeHtml(el.label)}</div>`
      : (st?.attributes?.friendly_name
        ? `<div class="ce-label">${this._escapeHtml(st.attributes.friendly_name)}</div>`
        : '');
    const bgClass = el.show_background === false ? ' no-background' : '';
    return `
      <div class="canvas-element canvas-element-sensor${bgClass}"
           style="${style}"
           data-element-id="${el.id}"
           data-element-type="sensor"
           data-entity="${el.entity || ''}"
           role="button"
           tabindex="0"
           aria-label="${this._escapeHtml(el.label || st?.attributes?.friendly_name || el.entity || 'Sensor')}">
        ${icon}
        <span class="ce-value">${this._escapeHtml(displayValue)}</span>
        ${label}
      </div>
    `;
  }

  _renderCanvasTemplate(el, style) {
    const rendered = this._templateResults.get(el.id) || '';
    const icon = el.icon ? `<ha-icon icon="${this._escapeHtml(el.icon)}"></ha-icon>` : '';
    const label = el.label ? `<div class="ce-label">${this._escapeHtml(el.label)}</div>` : '';
    return `
      <div class="canvas-element canvas-element-template"
           style="${style}"
           data-element-id="${el.id}"
           data-element-type="template"
           role="status"
           tabindex="0"
           aria-label="${this._escapeHtml(el.label || 'Template')}">
        ${icon}
        <span class="ce-value">${this._escapeHtml(rendered)}</span>
        ${label}
      </div>
    `;
  }

  _escapeHtml(text) {
    if (!text) return '';
    return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }


  static clampFloatingPosition(x,y,cw,ch,pw,ph) {
    return {x:Math.max(0,Math.min(Math.max(0,cw-pw),x)),y:Math.max(0,Math.min(Math.max(0,ch-ph),y))};
  }

  /**
   * The Multi-select button sits on the plan. Put it in the corner where it
   * covers no light or canvas element (top right first, as before); when
   * every corner is taken, shrink it to its icon in the least crowded one.
   * The choice depends only on the layout, so the button does not wander.
   */
  static chooseToggleCorner(cw, ch, full, icon, rects, inset = 8) {
    const corners = ['top-right', 'top-left', 'bottom-right', 'bottom-left'];
    const covered = (corner, size) => {
      const x = corner.endsWith('left') ? inset : cw - inset - size.w;
      const y = corner.startsWith('top') ? inset : ch - inset - size.h;
      return rects.filter(r => r.x < x + size.w && r.x + r.w > x && r.y < y + size.h && r.y + r.h > y).length;
    };
    for (const corner of corners) if (covered(corner, full) === 0) return { corner, iconOnly: false };
    let best = null;
    for (const corner of corners) {
      const count = covered(corner, icon);
      if (!best || count < best.count) best = { corner, iconOnly: true, count };
    }
    return { corner: best.corner, iconOnly: true };
  }

  _placeMultiSelectToggle() {
    const button = this.shadowRoot?.getElementById('multiSelectToggle'), canvas = this._els?.canvas;
    if (!button || !canvas) return;
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    if (!cw || !ch) return;
    const origin = canvas.getBoundingClientRect();
    const rects = [...canvas.querySelectorAll('.light,.canvas-element')].map(el => {
      const r = el.getBoundingClientRect();
      return { x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height };
    }).filter(r => r.w > 0 && r.h > 0);
    button.classList.remove('icon-only');
    const full = { w: button.offsetWidth, h: button.offsetHeight };
    const choice = SpatialLightColorCard.chooseToggleCorner(cw, ch, full, { w: 36, h: Math.max(36, full.h) }, rects);
    button.classList.toggle('icon-only', choice.iconOnly);
    if (button.dataset.corner !== choice.corner) button.dataset.corner = choice.corner;
  }

  _controlsWanted() {
    return !!(this._config.always_show_controls || this._selectedLights.size > 0 || this._config.default_entity);
  }

  /**
   * `always_show_scenes` with nothing for the wheel and sliders to act on:
   * the controls block shows the scene strip alone.
   */
  _scenesOnly() {
    return !!(this._config.always_show_scenes && !this._controlsWanted() && this._getMatchingScenes().length);
  }

  _syncFloatingControls() {
    const panel=this._els?.controlsFloating;
    this._els?.canvas?.classList.toggle('selecting',this._floatingSelectionPointer!=null||this._selectionPointerId!=null);
    const multi=this.shadowRoot?.getElementById('multiSelectToggle');if(multi)multi.setAttribute('aria-pressed',String(!!this._multiSelect));
    if(!panel)return;
    const scenesOnly=this._scenesOnly(),wanted=this._controlsWanted()||scenesOnly;
    panel.classList.toggle('scenes-only',scenesOnly);
    const selecting=this._config.floating_controls_hide_during_selection&&this._floatingSelectionPointer!=null;
    panel.classList.toggle('selection-in-progress',!!selecting);
    panel.classList.toggle('visible',wanted&&!selecting);
    panel.inert=!wanted||!!selecting;
    if(wanted&&!selecting)this._positionFloatingControls();
  }


  static chooseFloatingPosition(cw,ch,pw,ph,points,prior=null) {
    const maxX=Math.max(0,cw-pw),maxY=Math.max(0,ch-ph),margin=8;
    const clamp=(v,max)=>Math.max(0,Math.min(max,v));
    const selected=points.filter(p=>p.selected);
    const center=selected.length?{x:selected.reduce((a,p)=>a+p.x,0)/selected.length,y:selected.reduce((a,p)=>a+p.y,0)/selected.length}:{x:cw/2,y:ch/2};
    const xs=new Set([0,maxX,clamp(margin,maxX),clamp(maxX-margin,maxX),maxX/2,clamp(center.x-pw/2,maxX)]);
    const ys=new Set([0,maxY,clamp(margin,maxY),clamp(maxY-margin,maxY),maxY/2,clamp(center.y-ph/2,maxY)]);
    for(const p of points){const r=p.r||18;xs.add(clamp(p.x-r-pw-margin,maxX));xs.add(clamp(p.x+r+margin,maxX));ys.add(clamp(p.y-r-ph-margin,maxY));ys.add(clamp(p.y+r+margin,maxY));}
    // Bound work for installations with hundreds of lights.
    const sample=set=>{const a=[...set].sort((a,b)=>a-b);return a.length<=24?a:Array.from({length:24},(_,i)=>a[Math.round(i*(a.length-1)/23)]);};
    let best=null;
    for(const x of sample(xs))for(const y of sample(ys)){
      let cover=0;
      for(const p of points){
        const r=p.r||18,dx=Math.max(x-p.x,0,p.x-x-pw),dy=Math.max(y-p.y,0,p.y-y-ph);
        if(dx*dx+dy*dy<r*r)cover+=p.selected?5:1;
      }
      const dist=Math.hypot(center.x-Math.max(x,Math.min(x+pw,center.x)),center.y-Math.max(y,Math.min(y+ph,center.y)));
      const drift=prior?Math.hypot(x-prior.x,y-prior.y):0;
      const score=cover*1000+dist/Math.max(cw,ch)*25+drift/Math.max(cw,ch)*2+(maxY-y)*.0001;
      if(!best||score<best.score)best={x,y,score,cover};
    }
    return best||{x:0,y:0,score:0,cover:0};
  }

  _floatingSelectionKey() {
    return JSON.stringify([...this._selectedLights].sort());
  }

  _positionFloatingControls() {
    const panel=this._els?.controlsFloating,canvas=this._els?.canvas;
    if(!panel||!canvas||this._floatingControlDrag||this._floatingPanelPointer!=null||
      this._floatingSelectionPointer!=null||this._selectionPointerId!=null||this._activeSliderGesture||this._colorWheelGesture||!panel.classList.contains('visible'))return;
    const cw=canvas.clientWidth,ch=canvas.clientHeight;
    if(!cw||!ch)return;
    const selectionKey=this._floatingSelectionKey();
    let anchor=this._floatingControlAnchor;
    if(this._config.floating_controls_auto_place&&anchor&&anchor.selectionKey!==selectionKey){this._floatingControlAnchor=null;anchor=null;}
    if(anchor&&this._config.floating_controls_draggable){
      panel.classList.add('floating-moved');
      panel.style.width=Math.max(1,Math.min(anchor.width,cw))+'px';
      const p=SpatialLightColorCard.clampFloatingPosition(anchor.x*cw,anchor.y*ch,cw,ch,panel.offsetWidth,panel.offsetHeight);
      panel.style.left=p.x+'px';panel.style.top=p.y+'px';return;
    }
    if(!this._config.floating_controls_auto_place)return;
    const pw=panel.offsetWidth,ph=panel.offsetHeight;
    if(!pw||!ph)return;
    const key=JSON.stringify([selectionKey,cw,ch,pw,ph,this._config.positions]);
    if(this._autoFloatingKey===key&&panel.classList.contains('floating-moved'))return;
    const rect=canvas.getBoundingClientRect(),scaleX=cw/Math.max(1,rect.width),scaleY=ch/Math.max(1,rect.height);
    const points=[...this.shadowRoot.querySelectorAll('.light,.canvas-element,.multi-select-toggle')].map(el=>{
      const r=el.getBoundingClientRect();return {x:(r.left+r.width/2-rect.left)*scaleX,y:(r.top+r.height/2-rect.top)*scaleY,r:Math.max(r.width*scaleX,r.height*scaleY)/2+6,selected:el.classList.contains('selected')||this._selectedLights.has(el.dataset.entity)};
    });
    const p=SpatialLightColorCard.chooseFloatingPosition(cw,ch,pw,ph,points,this._autoFloatingPosition);
    this._autoFloatingKey=key;this._autoFloatingPosition=p;
    panel.classList.add('floating-moved');panel.style.width=Math.max(1,Math.min(pw,cw))+'px';
    panel.style.left=p.x+'px';panel.style.top=p.y+'px';
  }

  _moveFloatingControls(x,y) {
    const panel=this._els.controlsFloating,canvas=this._els.canvas;
    const cw=canvas.clientWidth,ch=canvas.clientHeight;
    if(!cw||!ch)return;
    if(!panel.classList.contains('floating-moved')){
      const width=panel.offsetWidth;
      panel.classList.add('floating-moved');panel.style.width=Math.max(1,Math.min(width,cw))+'px';
    }
    const p=SpatialLightColorCard.clampFloatingPosition(x,y,cw,ch,panel.offsetWidth,panel.offsetHeight);
    panel.style.left=p.x+'px';panel.style.top=p.y+'px';
    this._floatingControlAnchor={x:p.x/cw,y:p.y/ch,width:panel.offsetWidth,selectionKey:this._floatingSelectionKey()};
  }

  _resetFloatingControls() {
    this._floatingControlAnchor=null;this._autoFloatingKey=null;
    const panel=this._els?.controlsFloating;
    if(!panel)return;
    panel.classList.remove('floating-moved');
    for(const k of ['left','top','width'])panel.style.removeProperty(k);
    this._positionFloatingControls();
  }

  _attachFloatingControls() {
    const panel=this._els?.controlsFloating,canvas=this._els?.canvas;
    const handle=panel?.querySelector('.floating-drag-handle');
    this._floatingControlObserver?.disconnect();this._floatingControlObserver=null;
    if(!panel||!canvas)return;
    panel.addEventListener('pointerdown',e=>{this._floatingPanelPointer=e.pointerId;},true);
    const endPanel=e=>{if(this._floatingPanelPointer===e.pointerId)this._floatingPanelPointer=null;};
    panel.addEventListener('pointerup',endPanel,true);panel.addEventListener('pointercancel',endPanel,true);panel.addEventListener('lostpointercapture',endPanel,true);
    if(!handle){
      if(this._config.floating_controls_auto_place&&typeof ResizeObserver!=='undefined'){
        this._floatingControlObserver=new ResizeObserver(()=>this._positionFloatingControls());this._floatingControlObserver.observe(canvas);this._floatingControlObserver.observe(panel);
      }
      return;
    }
    const origin=()=>{
      const p=panel.getBoundingClientRect(),c=canvas.getBoundingClientRect();
      return {x:p.left-c.left,y:p.top-c.top};
    };
    handle.addEventListener('pointerdown',e=>{
      if(e.button!==0||this._floatingControlDrag)return;
      e.stopPropagation();e.preventDefault();
      const p=origin();
      this._floatingControlDrag={id:e.pointerId,x:e.clientX,y:e.clientY,left:p.x,top:p.y};
      handle.setPointerCapture(e.pointerId);
    });
    handle.addEventListener('pointermove',e=>{
      const drag=this._floatingControlDrag;
      if(!drag||drag.id!==e.pointerId)return;
      e.stopPropagation();e.preventDefault();
      const r=canvas.getBoundingClientRect();
      const sx=canvas.clientWidth/Math.max(1,r.width),sy=canvas.clientHeight/Math.max(1,r.height);
      this._moveFloatingControls(drag.left+(e.clientX-drag.x)*sx,drag.top+(e.clientY-drag.y)*sy);
    });
    const end=e=>{
      if(this._floatingControlDrag?.id!==e.pointerId)return;
      e.stopPropagation();this._floatingControlDrag=null;
      try{handle.releasePointerCapture(e.pointerId)}catch(_){}
      this._positionFloatingControls();
    };
    for(const event of ['pointerup','pointercancel','lostpointercapture'])handle.addEventListener(event,end);
    handle.addEventListener('dblclick',e=>{e.stopPropagation();this._resetFloatingControls();});
    handle.addEventListener('keydown',e=>{
      if(e.key==='Home'){e.preventDefault();e.stopPropagation();this._resetFloatingControls();return;}
      const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
      if(!delta)return;
      e.preventDefault();e.stopPropagation();
      const p=origin(),step=e.shiftKey?40:10;
      this._moveFloatingControls(p.x+delta[0]*step,p.y+delta[1]*step);
    });
    if(typeof ResizeObserver!=='undefined'){
      this._floatingControlObserver=new ResizeObserver(()=>this._positionFloatingControls());
      this._floatingControlObserver.observe(canvas);this._floatingControlObserver.observe(panel);
    }
    this._positionFloatingControls();
  }

  _renderControlsFloating(visible, controlContext) {
    const { avgState, tempRange } = controlContext;
    const clampedTemp = this._clampTemperature(avgState.temperature, tempRange);
    const brightnessPercent = Math.min(100, Math.max(0, (avgState.brightness / 255) * 100));
    const tempPercent = (tempRange.max > tempRange.min)
      ? Math.min(100, Math.max(0, ((clampedTemp - tempRange.min) / (tempRange.max - tempRange.min)) * 100))
      : 0;
    const brightnessColor = Array.isArray(avgState.color) ? `rgb(${avgState.color.join(',')})` : 'var(--accent-primary)';
    const presetsHtml = this._renderPresetsContent();
    return `
      <div class="controls-floating ${visible ? 'visible' : ''}${this._config.floating_controls_compact ? ' compact' : ''}${this._config.undo ? ' has-history' : ''}${this._config.floating_controls_draggable?' draggable':''}" id="controlsFloating" role="region" aria-label="Light controls">
        ${this._config.floating_controls_draggable?'<button type="button" class="floating-drag-handle" title="Drag to move; double-click or Home to reset" aria-label="Move light controls with arrow keys; Home resets"><svg width="24" height="8" viewBox="0 0 24 8" aria-hidden="true"><path d="M4 2H20M4 6H20" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></button>':''}
        <canvas id="colorWheelMini" class="color-wheel-mini" width="256" height="256" role="img" aria-label="Color picker"></canvas>
        <div class="slider-group">
          <div class="slider-row">
            <input type="range" class="slider" id="brightnessSlider" min="0" max="255" value="${avgState.brightness}" aria-label="Brightness" style="--slider-percent:${brightnessPercent}%;--slider-ratio:${brightnessPercent/100};--slider-fill:${brightnessColor};">
            <span class="slider-value" id="brightnessValue">${Math.round((avgState.brightness/255)*100)}%</span>
          </div>
          <div class="slider-row">
            <input type="range" class="slider temperature" id="temperatureSlider" min="${tempRange.min}" max="${tempRange.max}" value="${clampedTemp}" aria-label="Color temperature" style="--slider-percent:${tempPercent}%;--slider-ratio:${tempPercent/100};">
            <span class="slider-value" id="temperatureValue">${clampedTemp}K</span>
          </div>
        </div>
        <div class="presets-row${presetsHtml ? ' has-presets' : ''}">
          ${this._renderPowerToggle(controlContext)}
          <div class="preset-separator power-separator" aria-hidden="true"></div>
          <div class="presets-area">${presetsHtml}</div>${this._renderHistoryButtons()}
        </div>
        ${(this._config.group_presets.length || this._config.show_matching_scenes || this._config.shuffle_colors || this._config.show_save_scene || this._config.script_buttons.length) ? '<div class="group-preset-area" hidden></div>' : ''}
      </div>
    `;
  }

  _renderControlsBelow(controlContext) {
    const { avgState, tempRange } = controlContext;
    const clampedTemp = this._clampTemperature(avgState.temperature, tempRange);
    const brightnessPercent = Math.min(100, Math.max(0, (avgState.brightness / 255) * 100));
    const tempPercent = (tempRange.max > tempRange.min)
      ? Math.min(100, Math.max(0, ((clampedTemp - tempRange.min) / (tempRange.max - tempRange.min)) * 100))
      : 0;
    const brightnessColor = Array.isArray(avgState.color) ? `rgb(${avgState.color.join(',')})` : 'var(--accent-primary)';
    const centered = this._config.mobile_controls_layout === 'centered';
    const presetsHtml = this._renderPresetsContent(centered);
    return `
      <div class="controls-below ${this._controlsWanted() ? 'visible' : this._scenesOnly() ? 'visible scenes-only' : ''}${this._config.undo ? ' has-history' : ''}${this._config.show_power_button ? ' has-power' : ''}${centered ? ' mobile-centered' : ' mobile-compact'}" id="controlsBelow" role="region" aria-label="Light controls">
        <canvas id="colorWheelMini" class="color-wheel-mini" width="256" height="256" role="img" aria-label="Color picker"></canvas>
        <div class="slider-group">
          <div class="slider-row">
            <input type="range" class="slider" id="brightnessSlider" min="0" max="255" value="${avgState.brightness}" aria-label="Brightness" style="--slider-percent:${brightnessPercent}%;--slider-ratio:${brightnessPercent/100};--slider-fill:${brightnessColor};">
            <span class="slider-value" id="brightnessValue">${Math.round((avgState.brightness/255)*100)}%</span>
          </div>
          <div class="slider-row">
            <input type="range" class="slider temperature" id="temperatureSlider" min="${tempRange.min}" max="${tempRange.max}" value="${clampedTemp}" aria-label="Color temperature" style="--slider-percent:${tempPercent}%;--slider-ratio:${tempPercent/100};">
            <span class="slider-value" id="temperatureValue">${clampedTemp}K</span>
          </div>
        </div>
        <div class="presets-row${presetsHtml ? ' has-presets' : ''}">
          ${this._renderPowerToggle(controlContext)}
          <div class="preset-separator power-separator" aria-hidden="true"></div>
          <div class="presets-area">${presetsHtml}</div>${this._renderHistoryButtons()}
        </div>
        ${(this._config.group_presets.length || this._config.show_matching_scenes || this._config.shuffle_colors || this._config.show_save_scene || this._config.script_buttons.length) ? '<div class="group-preset-area" hidden></div>' : ''}
      </div>
    `;
  }

  _renderYamlModal() {
    return `
      <div class="modal-overlay ${this._yamlModalOpen ? 'visible' : ''}" id="yamlModal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
        <div class="modal">
          <div class="modal-header">
            <span class="modal-title" id="modalTitle">Configuration YAML</span>
            <button class="modal-close" id="closeModal" aria-label="Close">×</button>
          </div>
          <div class="yaml-output" id="yamlOutput" role="textbox" aria-multiline="true" aria-readonly="true"></div>
          <div class="modal-hint">Select all (Cmd/Ctrl+A) and copy (Cmd/Ctrl+C)</div>
        </div>
      </div>
    `;
  }

  _renderLargeColorWheel() {
    return `
      <div class="color-wheel-overlay" id="colorWheelOverlay">
        <div class="color-wheel-large-wrap">
          <canvas class="color-wheel-large" id="colorWheelLarge" width="512" height="512"></canvas>
        </div>
        <div class="color-wheel-footer">
          <div class="color-wheel-preview-swatch" id="colorWheelPreviewSwatch"></div>
          <button class="color-wheel-done-btn" id="colorWheelDoneBtn">Done</button>
        </div>
        <div class="color-wheel-hint">Drag to pick a color</div>
        <div class="color-wheel-magnifier" id="colorWheelMagnifier">
          <canvas id="colorWheelMagnifierCanvas" width="220" height="220"></canvas>
        </div>
      </div>
    `;
  }

  _updateControlValues(controlContext) {
    const context = controlContext || { avgState: { brightness: 128, temperature: 4000 }, tempRange: { min: 2000, max: 6500 } };
    const { avgState, tempRange } = context;
    const brightness = Number.isFinite(avgState?.brightness) ? avgState.brightness : 128;
    const temperature = Number.isFinite(avgState?.temperature)
      ? this._clampTemperature(avgState.temperature, tempRange)
      : this._clampTemperature(4000, tempRange);
    const brightnessPercent = Math.min(100, Math.max(0, (brightness / 255) * 100));
    const tempPercent = (tempRange.max > tempRange.min)
      ? Math.min(100, Math.max(0, ((temperature - tempRange.min) / (tempRange.max - tempRange.min)) * 100))
      : 0;
    const brightnessColor = Array.isArray(avgState?.color) ? `rgb(${avgState.color.join(',')})` : 'var(--accent-primary)';

    const brightnessActive = this._activeSliderGesture === 'brightness';
    const temperatureActive = this._activeSliderGesture === 'temperature';

    if (this._els.brightnessSlider) {
      // Don't clobber the slider position while the user is actively dragging
      // it — the gesture handler is the source of truth for both the thumb
      // (`value`) and the fill (`--slider-percent` / `--slider-ratio`).
      if (!brightnessActive) {
        this._els.brightnessSlider.value = String(brightness);
        this._els.brightnessSlider.style.setProperty('--slider-percent', `${brightnessPercent}%`);
        this._els.brightnessSlider.style.setProperty('--slider-ratio', `${brightnessPercent / 100}`);
      }
      // Fill color (`--slider-fill`) reflects the averaged color of the
      // selected lights; safe to update at any time since brightness changes
      // don't change the color stops.
      this._els.brightnessSlider.style.setProperty('--slider-fill', brightnessColor);
    }
    if (this._els.brightnessValue && !brightnessActive) {
      this._els.brightnessValue.textContent = `${Math.round((brightness / 255) * 100)}%`;
    }
    if (this._els.temperatureSlider) {
      if (this._els.temperatureSlider.min !== String(tempRange.min)) {
        this._els.temperatureSlider.min = String(tempRange.min);
      }
      if (this._els.temperatureSlider.max !== String(tempRange.max)) {
        this._els.temperatureSlider.max = String(tempRange.max);
      }
      if (!temperatureActive) {
        this._els.temperatureSlider.value = String(temperature);
        this._els.temperatureSlider.style.setProperty('--slider-percent', `${tempPercent}%`);
        this._els.temperatureSlider.style.setProperty('--slider-ratio', `${tempPercent / 100}`);
      }
    }
    if (this._els.temperatureValue && !temperatureActive) {
      this._els.temperatureValue.textContent = `${temperature}K`;
    }

    // H7: capability gating — disable controls without a supported target.
    // Layout space is preserved; only `disabled` attribute / `.disabled` class change.
    const caps = this._getControlCapabilities(context.controlled || []);
    if (this._els.brightnessSlider) {
      this._els.brightnessSlider.disabled = !caps.brightness;
    }
    if (this._els.temperatureSlider) {
      this._els.temperatureSlider.disabled = !caps.color_temp;
    }
    if (this._els.colorWheel) {
      this._els.colorWheel.classList.toggle('disabled', !caps.rgb);
    }
    // Toggle classes on the controls container so preset rows can be dimmed.
    const containers = [this._els.controlsFloating, this._els.controlsBelow].filter(Boolean);
    containers.forEach(c => {
      c.classList.toggle('no-rgb-support', !caps.rgb);
      c.classList.toggle('no-temp-support', !caps.color_temp);
      c.classList.toggle('no-brightness-support', !caps.brightness);
    });
    this._updatePowerToggle(context.controlled || []);
    this._updateRelativeBrightnessHint(context.controlled||[]);
  }

  _updateSliderVisual(el) {
    if (!el) return;
    const min = parseFloat(el.min || '0');
    const max = parseFloat(el.max || '100');
    const val = parseFloat(el.value || '0');
    const percent = Number.isFinite(min) && Number.isFinite(max) && max > min
      ? Math.min(100, Math.max(0, ((val - min) / (max - min)) * 100))
      : 0;
    el.style.setProperty('--slider-percent', `${percent}%`);
    el.style.setProperty('--slider-ratio', `${percent / 100}`);
  }

  _bindSliderGesture(el) {
    if (!el) return;

    const gestureKind = el.id === 'brightnessSlider' ? 'brightness'
      : el.id === 'temperatureSlider' ? 'temperature'
      : null;

    // `preview` draws the value on the plan; the lights get it on release.
    const updateVisuals = (preview) => {
      this._updateSliderVisual(el);
      if (preview && gestureKind) this._previewGesture(gestureKind, parseInt(el.value, 10));
      // Manually update labels since programmatic changes don't fire input events
      if (el.id === 'brightnessSlider' && this._els.brightnessValue) {
        const pct = Math.round((parseInt(el.value, 10) / 255) * 100);
        this._els.brightnessValue.textContent = `${pct}%`;
      } else if (el.id === 'temperatureSlider' && this._els.temperatureValue) {
        this._els.temperatureValue.textContent = `${el.value}K`;
      }
    };

    const state = {
      pointerId: null,
      startX: 0,
      startY: 0,
      startValue: null,
      isScrolling: false,
      locked: false
    };

    el.addEventListener('pointerdown', (e) => {
      // Prevent default browser dragging to ensure we handle the gesture
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch (_) { /* pointer may already be gone */ }

      state.pointerId = e.pointerId;
      state.startX = e.clientX;
      state.startY = e.clientY;
      state.startValue = el.value;
      state.isScrolling = false;
      state.locked = false;
      // Mark gesture active so `_updateControlValues` skips clobbering this
      // slider while the user's finger is down.
      if (gestureKind) this._activeSliderGesture = gestureKind;

      // Immediate update on tap start. A touch may still turn out to be a
      // page scroll, so only a mouse press previews on the plan right away.
      this._applyPointerValue(el, e.clientX);
      updateVisuals(e.pointerType === 'mouse');
    });

    el.addEventListener('pointermove', (e) => {
      if (state.pointerId !== e.pointerId) return;
      if (state.isScrolling) return;

      const dx = Math.abs(e.clientX - state.startX);
      const dy = Math.abs(e.clientY - state.startY);

      // Check for scroll intent if not yet locked
      if (!state.locked && (dx > 6 || dy > 6)) {
        state.locked = true;
        if (dy > dx) {
          // Vertical scroll detected - Revert interaction
          state.isScrolling = true;
          el.value = state.startValue;
          updateVisuals(false);
          this._clearGesturePreview();
          if (this._activeSliderGesture === gestureKind) this._activeSliderGesture = null;
          try { el.releasePointerCapture(e.pointerId); } catch (_) { /* may not have capture */ }
          return;
        }
      }

      // If we aren't scrolling, follow the finger
      this._applyPointerValue(el, e.clientX);
      updateVisuals(state.locked || e.pointerType === 'mouse');
    });

    const endInteraction = (e) => {
      if (state.pointerId !== e.pointerId) return;
      try { el.releasePointerCapture(e.pointerId); } catch (_) { /* may not have capture */ }
      state.pointerId = null;
      if (this._activeSliderGesture === gestureKind) this._activeSliderGesture = null;

      if (!state.isScrolling) {
        // Commit change: the one command of this gesture
        if (gestureKind) this._previewGesture(gestureKind, parseInt(el.value, 10));
        if (el.id === 'brightnessSlider') {
          this._pendingBrightness = parseInt(el.value, 10);
          this._handleBrightnessChange();
        } else if (el.id === 'temperatureSlider') {
          this._pendingTemperature = parseInt(el.value, 10);
          this._handleTemperatureChange();
        }
        this._commitGesturePreview();
      } else {
        this._clearGesturePreview();
      }
    };

    el.addEventListener('pointerup', endInteraction);
    el.addEventListener('pointercancel', endInteraction);
  }

  _applyPointerValue(el, clientX) {
    const rect = el.getBoundingClientRect();
    const min = parseFloat(el.min);
    const max = parseFloat(el.max);

    // The thumb size matches CSS --slider-thumb-size: 26px
    const thumbSize = 26;

    // Calculate the effective travel distance of the thumb's center
    const availableWidth = rect.width - thumbSize;

    // Offset relative to the start of the travel area
    let offset = clientX - rect.left - (thumbSize / 2);

    // In RTL layouts, the slider direction is reversed
    const isRTL = getComputedStyle(el).direction === 'rtl';
    if (isRTL) {
      offset = availableWidth - offset;
    }

    let pct = 0;
    if (availableWidth > 0) {
      pct = offset / availableWidth;
    }

    pct = Math.max(0, Math.min(1, pct));
    el.value = Math.round(min + pct * (max - min));
  }

  /** ---------- Events ---------- */
  connectedCallback() {
    if (!this._boundKeyDown) {
      this._boundKeyDown = (e) => this._handleKeyDown(e);
      document.addEventListener('keydown', this._boundKeyDown);
    }
    if (typeof window !== 'undefined') {
      if (this._boundIconsetAdded) window.removeEventListener('iron-iconset-added', this._boundIconsetAdded);
      this._boundIconsetAdded = () => this._refreshEntityIcons();
      window.addEventListener('iron-iconset-added', this._boundIconsetAdded);
      if (this._boundMoreInfo) window.removeEventListener('hass-more-info', this._boundMoreInfo);
      this._boundMoreInfo = (event) => {
        if (event.detail && 'entityId' in event.detail) {
          this._moreInfoOpen = Boolean(event.detail.entityId);
          this._syncOverlayState();
        }
      };
      window.addEventListener('hass-more-info', this._boundMoreInfo, { passive: true });

      // Edit-positions channel. Only a card living inside the editor's
      // preview may enter edit mode; the live dashboard card ignores these
      // broadcasts entirely.
      if (this._boundEditModeChange) window.removeEventListener('spatial-card-edit-mode', this._boundEditModeChange);
      this._boundEditModeChange = (e) => {
        const d = e.detail || {};
        if (!this._isInsideEditorPreview()) return;
        const active = !!d.active;
        if (this._editPositionsMode === active && (!active || this._editorId === d.editorId)) return;
        this._editPositionsMode = active;
        this._editorId = active ? (d.editorId || null) : null;
        if (this._hass && this._config && this._config.entities) this._renderAll();
      };
      window.addEventListener('spatial-card-edit-mode', this._boundEditModeChange);
      if (this._isInsideEditorPreview()) {
        // The preview card is recreated by HA on config changes; ask any
        // live editor for the current edit-mode state (the reply callback
        // is invoked synchronously during dispatch).
        window.dispatchEvent(new CustomEvent('spatial-card-preview-hello', {
          detail: {
            reply: (editorId, active) => {
              this._editPositionsMode = !!active;
              this._editorId = active ? editorId : null;
            },
          },
        }));
      } else if (this._editPositionsMode) {
        // Re-parented outside a preview (e.g. dialog closed): drop edit mode.
        this._editPositionsMode = false;
        this._editorId = null;
      }

      // H11: cancel in-flight gestures when the tab is hidden or the window
      // loses focus. Mobile browsers don't always emit `pointercancel` on
      // backgrounding, leaving `_dragState` and timers stuck.
      if (this._boundVisibilityChange) document.removeEventListener('visibilitychange', this._boundVisibilityChange);
      this._boundVisibilityChange = () => {
        if (document.hidden) {
          this._cancelActiveInteractions();
        } else {
          // Tab just became visible. While hidden, browsers throttle rAF and
          // the ha-icon iconset may have been buffering. Force a full refresh
          // of the canvas-y bits and icons so nothing is left stale.
          if (this._els.colorWheel) this._requestColorWheelDraw(true);
          this._refreshEntityIcons();
          this._updateAllGlows();
        }
      };
      document.addEventListener('visibilitychange', this._boundVisibilityChange);
      if (this._boundWindowBlur) window.removeEventListener('blur', this._boundWindowBlur);
      this._boundWindowBlur = () => this._cancelActiveInteractions();
      window.addEventListener('blur', this._boundWindowBlur);
    }
    this._watchFloorplanSource();
    if(this._hass&&this._els?.canvas)this._queueHassVisualUpdate(true);
  }
  disconnectedCallback() {
    this._closeSceneDialog();
    if(this._scenePreviewRaf!=null)cancelAnimationFrame(this._scenePreviewRaf);this._scenePreviewRaf=null;this._scenePreviewLastScan=0;
    this._cancelHassVisualUpdate();
    this._disposeSharedBackend();
    this._floatingControlObserver?.disconnect();this._floatingControlObserver=null;
    this._floatingSelectionPointer=null;this._floatingControlDrag=null;
    if(this._sharedFieldRaf!=null){cancelAnimationFrame(this._sharedFieldRaf);this._sharedFieldRaf=null;}
    this._sharedFieldMasks?.clear();
    this._sharedFieldBuffers=null;this._sharedFieldLastKey=null;
    this._stopFloorplanSourceWatch();
    if (this._boundKeyDown) {
      document.removeEventListener('keydown', this._boundKeyDown);
      this._boundKeyDown = null;
    }
    if (this._raf) cancelAnimationFrame(this._raf);
    if (this._selectionRaf) {
      cancelAnimationFrame(this._selectionRaf);
      this._selectionRaf = null;
    }
    if (this._selectionHoldTimer) {
      clearTimeout(this._selectionHoldTimer);
      this._selectionHoldTimer = null;
    }
    this._selectionTouchClaim = null;
    if (this._boundIconsetAdded && typeof window !== 'undefined') {
      window.removeEventListener('iron-iconset-added', this._boundIconsetAdded);
      this._boundIconsetAdded = null;
    }
    if (this._boundMoreInfo && typeof window !== 'undefined') {
      window.removeEventListener('hass-more-info', this._boundMoreInfo);
      this._boundMoreInfo = null;
    }
    if (this._boundEditModeChange && typeof window !== 'undefined') {
      window.removeEventListener('spatial-card-edit-mode', this._boundEditModeChange);
      this._boundEditModeChange = null;
    }
    if (this._boundVisibilityChange) {
      document.removeEventListener('visibilitychange', this._boundVisibilityChange);
      this._boundVisibilityChange = null;
    }
    if (this._boundWindowBlur && typeof window !== 'undefined') {
      window.removeEventListener('blur', this._boundWindowBlur);
      this._boundWindowBlur = null;
    }
    if (this._longPressTimer) {
      clearTimeout(this._longPressTimer);
      this._longPressTimer = null;
    }
    if (this._iconRefreshHandle) {
      clearTimeout(this._iconRefreshHandle);
      this._iconRefreshHandle = null;
    }
    if (this._iconRehydrateHandle) {
      clearTimeout(this._iconRehydrateHandle);
      this._iconRehydrateHandle = null;
    }
    if (this._colorWheelObserver) {
      this._colorWheelObserver.disconnect();
      this._colorWheelObserver = null;
    }
    if (this._canvasObserver) {
      this._canvasObserver.disconnect();
      this._canvasObserver = null;
    }
    if (this._glowResizeTimer) {
      clearTimeout(this._glowResizeTimer);
      this._glowResizeTimer = null;
    }
    if (this._colorWheelFrame) {
      const cancel = this._colorWheelCancel || (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : clearTimeout);
      cancel(this._colorWheelFrame);
      this._colorWheelFrame = null;
    }
    this._pendingTap = null;
    this._longPressTriggered = false;
    this._moreInfoOpen = false;
    this._largeColorWheelOpen = false;
    if (this._colorWheelLongPressTimer) {
      clearTimeout(this._colorWheelLongPressTimer);
      this._colorWheelLongPressTimer = null;
    }
    this._colorWheelLongPressed = false;
    this._largeWheelGesture = null;
    this._clearGesturePreview();
    for (const kind of Object.keys(this._sliderCommitTimers)) {
      if (this._sliderCommitTimers[kind]) {
        clearTimeout(this._sliderCommitTimers[kind]);
        this._sliderCommitTimers[kind] = null;
      }
    }
    if (this._announceTimer) {
      clearTimeout(this._announceTimer);
      this._announceTimer = null;
    }
    this.classList.remove('overlay-active');

    // Clean up canvas element state
    this._unsubscribeTemplates();
    this._pendingElementTap = null;
    this._elementLongPressTriggered = false;
    if (this._elementLongPressTimer) {
      clearTimeout(this._elementLongPressTimer);
      this._elementLongPressTimer = null;
    }
    if (this._elementTapTimeout) {
      clearTimeout(this._elementTapTimeout);
      this._elementTapTimeout = null;
    }

    if (this._zigbeeGroupsUnsub) {
      try { this._zigbeeGroupsUnsub(); } catch (_) { /* ignore */ }
      this._zigbeeGroupsUnsub = null;
    }
    if (this._zigbeeGroupsRefreshTimer) {
      clearTimeout(this._zigbeeGroupsRefreshTimer);
      this._zigbeeGroupsRefreshTimer = null;
    }
  }

  _attachEventListeners() {
    // Pointer events on canvas (unified)
    if (this._els.canvas) {
      this._els.canvas.addEventListener('pointerdown', (e) => this._onPointerDown(e));
      this._els.canvas.addEventListener('pointermove', (e) => this._onPointerMove(e));
      this._els.canvas.addEventListener('pointerup', (e) => this._onPointerUp(e));
      this._els.canvas.addEventListener('pointercancel', (e) => this._onPointerCancel(e));
      // Non-passive on purpose: the first cancelable touchmove is the one
      // chance to claim the gesture before the browser starts scrolling.
      this._els.canvas.addEventListener('touchmove', (e) => this._handleCanvasTouchMove(e), { passive: false });
      this._els.canvas.addEventListener('dblclick', (e) => this._handleCanvasDoubleClick(e));
      this._els.canvas.addEventListener('contextmenu', (e) => this._handleCanvasContextMenu(e));
      // Reposition labels when hovering over lights (delegated, deferred to next frame
      // so :hover pseudo-class is fully applied before we check it)
      this._els.canvas.addEventListener('pointerover', (e) => {
        const light = e.target.closest('.light');
        if (light && e.pointerType === 'mouse') {
          requestAnimationFrame(() => this._repositionLabels());
        }
      });
    }

    // Modal close
    const closeModal = this.shadowRoot.getElementById('closeModal');
    if (closeModal) {
      closeModal.addEventListener('click', () => {
        this._yamlModalOpen = false;
        if (this._els.yamlModal) this._els.yamlModal.classList.remove('visible');
        this._syncOverlayState();
      });
    }
    if (this._els.yamlModal) {
      this._els.yamlModal.addEventListener('click', (e) => {
        if (e.target === this._els.yamlModal) {
          this._yamlModalOpen = false;
          this._els.yamlModal.classList.remove('visible');
          this._syncOverlayState();
        }
      });
    }

    // Controls events
    if (this._els.colorWheel) {
      this._els.colorWheel.addEventListener('pointerdown', (e) => {
        const isTouchLike = e.pointerType === 'touch' || e.pointerType === 'pen' || !e.pointerType;
        this._colorWheelActive = true;
        this._colorWheelLongPressed = false;
        this._colorWheelGesture = {
          pointerId: e.pointerId,
          isTouch: isTouchLike,
          startScroll: this._getScrollPosition(),
          scrolled: false,
          pendingColor: null,
          longPressActive: true,  // defer all color application while long-press might fire
        };
        e.preventDefault();
        try { e.target.setPointerCapture?.(e.pointerId); } catch (_) { /* pointer may already be gone */ }

        // Long-press detection for large color wheel
        if (this._colorWheelLongPressTimer) clearTimeout(this._colorWheelLongPressTimer);
        this._colorWheelLongPressStart = { x: e.clientX, y: e.clientY };
        const longPressDelay = isTouchLike ? 400 : 600;
        this._colorWheelLongPressTimer = setTimeout(() => {
          this._colorWheelLongPressTimer = null;
          this._colorWheelLongPressed = true;
          this._colorWheelActive = false;
          e.target.releasePointerCapture?.(e.pointerId);
          if (navigator.vibrate) navigator.vibrate(30);
          this._clearGesturePreview();
          this._openLargeColorWheel();
        }, longPressDelay);

        // Nothing is sent before release. A mouse press previews at once; a
        // touch waits for movement, because it may be the start of a scroll.
        const color = this._getColorWheelColorAtEvent(e);
        if (color) {
          this._colorWheelGesture.pendingColor = color;
          if (!isTouchLike) this._previewGesture('color', color);
        }
      });
      this._els.colorWheel.addEventListener('pointermove', (e) => {
        if (this._colorWheelActive) {
          const gesture = this._colorWheelGesture;
          if (!gesture || (gesture.pointerId !== undefined && gesture.pointerId !== e.pointerId)) return;

          // Cancel long-press if finger/pointer moved too far
          if (this._colorWheelLongPressTimer && this._colorWheelLongPressStart) {
            const dx = e.clientX - this._colorWheelLongPressStart.x;
            const dy = e.clientY - this._colorWheelLongPressStart.y;
            if (Math.sqrt(dx * dx + dy * dy) > 8) {
              clearTimeout(this._colorWheelLongPressTimer);
              this._colorWheelLongPressTimer = null;
              gesture.longPressActive = false;
            }
          }

          const scrollPos = this._getScrollPosition();
          if (scrollPos.x !== gesture.startScroll.x || scrollPos.y !== gesture.startScroll.y) {
            gesture.scrolled = true;
            if (this._colorWheelLongPressTimer) { clearTimeout(this._colorWheelLongPressTimer); this._colorWheelLongPressTimer = null; }
            this._clearGesturePreview();
            return;
          }

          const color = this._getColorWheelColorAtEvent(e);
          if (!color) return;

          // The plan follows the pointer; the lights get one command on release.
          if (!gesture.isTouch) e.preventDefault();
          gesture.pendingColor = color;
          this._previewGesture('color', color);
        }
      });
      this._els.colorWheel.addEventListener('pointerup', (e) => {
        // Cancel any pending long-press timer
        if (this._colorWheelLongPressTimer) { clearTimeout(this._colorWheelLongPressTimer); this._colorWheelLongPressTimer = null; }

        this._colorWheelActive = false;
        e.target.releasePointerCapture?.(e.pointerId);

        // If long press triggered, don't apply color from mini wheel
        if (this._colorWheelLongPressed) {
          this._colorWheelLongPressed = false;
          this._colorWheelGesture = null;
          return;
        }

        const gesture = this._colorWheelGesture;
        this._colorWheelGesture = null;
        if (!gesture || gesture.pointerId !== e.pointerId) return;

        // The release is the only point at which the colour is sent.
        const color = gesture.scrolled ? null : (this._getColorWheelColorAtEvent(e) || gesture.pendingColor);
        if (color) {
          this._previewGesture('color', color);
          this._applyColorWheelSelection(color);
          this._commitGesturePreview();
        } else {
          this._clearGesturePreview();
        }
      });
      this._els.colorWheel.addEventListener('pointercancel', (e) => {
        if (this._colorWheelLongPressTimer) { clearTimeout(this._colorWheelLongPressTimer); this._colorWheelLongPressTimer = null; }
        this._colorWheelActive = false;
        this._colorWheelLongPressed = false;
        e.target.releasePointerCapture?.(e.pointerId);
        this._colorWheelGesture = null;
        this._clearGesturePreview();
      });
    }
    // Preset click and highlight handlers (color + temperature)
    this._bindPresetHandlers();
    const groupPresetArea = this.shadowRoot.querySelector('.group-preset-area');
    if (groupPresetArea) {
      groupPresetArea.addEventListener('pointerdown', e => e.stopPropagation());
      groupPresetArea.addEventListener('click', e => {
        const button = e.target.closest('button');
        if (!button || button.disabled || button.getAttribute('aria-disabled')==='true') return;
        e.stopPropagation();
        if (button.dataset.groupPreset !== undefined) this._applySceneTile('preset:'+button.dataset.groupPreset,()=>this._applyGroupPreset(Number(button.dataset.groupPreset)));
        else if (button.dataset.matchingScene) this._applySceneTile('scene:'+button.dataset.matchingScene,()=>this._activateMatchingScene(button.dataset.matchingScene));
        else if (button.hasAttribute('data-shuffle-colors')) this._shuffleSelectedColors();
        else if(button.hasAttribute('data-open-palettes'))this._openColorPalettes();
        else if(button.hasAttribute('data-save-light-scene'))this._saveSelectionScene();
        else if(button.dataset.selectionScript!==undefined)this._runSelectionScript(Number(button.dataset.selectionScript));
      });
    }
    if (this._els.brightnessSlider) {
      // Input/Change listeners kept for keyboard support but logic dominated by
      // pointer events. Change commits are debounced so a held arrow key doesn't
      // stream a service call per step; pointer gestures commit directly.
      this._els.brightnessSlider.addEventListener('input', (e) => this._handleBrightnessInput(e));
      this._els.brightnessSlider.addEventListener('change', () => this._scheduleSliderCommit('brightness'));
      this._bindSliderGesture(this._els.brightnessSlider);
    }
    if (this._els.temperatureSlider) {
      this._els.temperatureSlider.addEventListener('input', (e) => this._handleTemperatureInput(e));
      this._els.temperatureSlider.addEventListener('change', () => this._scheduleSliderCommit('temperature'));
      this._bindSliderGesture(this._els.temperatureSlider);
    }
    if (this._els.powerToggle) {
      // Group on/off for whatever the controls are driving (selection, else
      // default_entity) — same any-off → all-on rule as the Space key.
      this._els.powerToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        this._toggleSelection(this._getControlledEntities());
      });
    }
  }

  /**
   * Trailing debounce for slider `change` commits (keyboard arrows fire one
   * change per step). Safe against double-commit: `_handleBrightnessChange` /
   * `_handleTemperatureChange` no-op once the pending value has been consumed
   * (e.g. by a pointer-gesture release or `_cancelActiveInteractions`).
   */
  _scheduleSliderCommit(kind) {
    const COMMIT_DEBOUNCE = 150;
    const timers = this._sliderCommitTimers;
    if (timers[kind]) clearTimeout(timers[kind]);
    timers[kind] = setTimeout(() => {
      timers[kind] = null;
      if (kind === 'brightness') this._handleBrightnessChange();
      else this._handleTemperatureChange();
      this._commitGesturePreview();
    }, COMMIT_DEBOUNCE);
  }

  _rerenderLightIconsOnly() {
    const nodes = this.shadowRoot.querySelectorAll('.light');
    nodes.forEach(light => {
      const entity = light.dataset.entity;
      const iconWrap = light.querySelector('.light-icon, ha-icon, ha-svg-icon, .light-icon-emoji');
      if (iconWrap) iconWrap.remove();
      if (this._config.show_entity_icons || this._config.icon_only_mode) {
        const iconData = this._getEntityIconData(entity);
        light.insertAdjacentHTML('afterbegin', this._renderIcon(iconData));
      }
    });
    this._refreshEntityIcons();
  }

  _rerenderLightsForDisplayMode() {
    // Re-render lights to apply icon-only mode changes
    const nodes = this.shadowRoot.querySelectorAll('.light');
    nodes.forEach(light => {
      const entity_id = light.dataset.entity;
      const st = this._hass?.states[entity_id];
      if (!st) return;

      const [domain] = entity_id.split('.');
      const isOn = st.state === 'on';
      const color = this._resolveEntityColor(entity_id, isOn, st.attributes);

      // Determine if this light should be icon-only
      const isIconOnly = this._config.icon_only_overrides[entity_id] !== undefined
        ? this._config.icon_only_overrides[entity_id]
        : this._config.icon_only_mode;

      // Toggle icon-only class
      light.classList.toggle('icon-only', isIconOnly);

      // Update background/color styling
      if (isIconOnly) {
        light.style.background = 'transparent';
        if (color !== 'transparent') {
          light.style.setProperty('--light-color', color);
        }
      } else {
        light.style.removeProperty('--light-color');
        if (color !== 'transparent') {
          light.style.background = color;
          light.style.setProperty('--light-bg', color);
        } else {
          light.style.background = '';
          light.style.removeProperty('--light-bg');
        }
      }

      // Ensure icons are present in icon-only mode
      const iconWrap = light.querySelector('.light-icon, ha-icon, ha-svg-icon, .light-icon-emoji');
      if (isIconOnly && !iconWrap) {
        const iconData = this._getEntityIconData(entity_id);
        light.insertAdjacentHTML('afterbegin', this._renderIcon(iconData));
      } else if (!isIconOnly && !this._config.show_entity_icons && iconWrap) {
        iconWrap.remove();
      }
    });
    this._refreshEntityIcons();
  }

  _updateLightSizes() {
    // Update all light sizes via CSS custom property
    const nodes = this.shadowRoot.querySelectorAll('.light');
    const defaultSize = this._config.light_size;
    const defaultIconScale = defaultSize / 56;

    nodes.forEach(light => {
      const entity_id = light.dataset.entity;
      const lightSize = this._config.size_overrides[entity_id] || defaultSize;
      const iconScale = lightSize / 56;

      // Apply size
      light.style.setProperty('--light-size', `${lightSize}px`);
      light.style.setProperty('--icon-scale', iconScale.toFixed(2));
    });
  }

  _commitSelection(newSelection) {
    const updatedSelection = new Set(this._safeSelectionOperands([...newSelection]));
    this._relativeBrightnessBasis=null;
    this._selectedLights.clear();
    updatedSelection.forEach(entity => this._selectedLights.add(entity));
    this.updateLights();
    const shouldDrawWheel =
      (this._config.always_show_controls || this._selectedLights.size > 0 || this._config.default_entity) &&
      Boolean(this._els.colorWheel);
    if (shouldDrawWheel) {
      this._requestColorWheelDraw();
    }
  }

  /** ---------- Keyboard ---------- */
  _handleKeyDown(e) {
    // True if focus is inside this card's shadow DOM, or this card is itself
    // the focused element. `composedPath()` walks across shadow boundaries —
    // the previous `shadowRoot.contains(active)` check missed elements inside
    // the shadow root because `document.activeElement` returns the host.
    const path = (typeof e.composedPath === 'function') ? e.composedPath() : [];
    if(path.some(el=>el?.classList?.contains('scene-modal'))||this.shadowRoot?.querySelector('.scene-modal[open]'))return;
    const isOurCard = path.includes(this);
    // The real focused element is the event's deep target (composedPath()[0]).
    // document.activeElement only reports the shadow HOST, so inputs inside
    // HA's own dialogs (all shadow DOM) were invisible to this guard and the
    // card hijacked Ctrl+A / arrows while the user typed in them.
    const deepActive = path.length ? path[0] : document.activeElement;
    const isEditable = deepActive && deepActive.tagName && (
      deepActive.tagName === 'INPUT' ||
      deepActive.tagName === 'TEXTAREA' ||
      deepActive.tagName === 'SELECT' ||
      deepActive.isContentEditable
    );
    if (isEditable && !isOurCard) return;

    // Undo/Redo — only when card is focused (or has selection), to avoid
    // hijacking these chords across the rest of the dashboard.
    const cardEngaged = isOurCard || this._selectedLights.size > 0 || this._editPositionsMode || this._largeColorWheelOpen;
    if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey) {
      if (!this._editPositionsMode && this._lightUndoStack.length) {
        // Light-state undo is reachable whenever the chip could be: the card
        // just made a change, so it doesn't need focus to own the chord.
        e.preventDefault();
        this._undoLightState();
        return;
      }
      if (!cardEngaged) return;
      e.preventDefault();
      this._undo();
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || (e.key === 'Z' && e.shiftKey))) {
      if (!this._editPositionsMode && this._lightRedoStack.length) {
        e.preventDefault();
        this._redoLightState();
        return;
      }
      if (!cardEngaged) return;
      e.preventDefault();
      this._redo();
    }
    // Escape → deselect and close panels
    if (e.key === 'Escape') {
      // Close large color wheel first if open
      if (this._largeColorWheelOpen) {
        this._closeLargeColorWheel();
        return;
      }
      // Only intercept Escape if there's something for us to close/clear,
      // otherwise let Escape behave normally for the rest of the dashboard.
      if (!cardEngaged && this._selectedLights.size === 0 && !this._yamlModalOpen && !this._moreInfoOpen) return;
      this._selectedLights.clear();this._multiSelect=false;this._relativeBrightnessBasis=null;
      if (this._yamlModalOpen) this._yamlModalOpen = false;
      if (this._els.yamlModal) this._els.yamlModal.classList.remove('visible');
      if (this._moreInfoOpen) {
        this.dispatchEvent(new CustomEvent('hass-more-info', {
          detail: { entityId: null },
          bubbles: true,
          composed: true,
        }));
      }
      this._moreInfoOpen = false;
      this._syncOverlayState();
      this.updateLights();
    }
    // Select all — only when card is engaged, otherwise leave Ctrl-A to the
    // rest of the page (text selection, native form behavior, etc.).
    if ((e.ctrlKey || e.metaKey) && e.key === 'a') {
      if (!cardEngaged) return;
      e.preventDefault();
      this._commitSelection(this._config.entities.filter(ent=>this._isGroupSelectable(ent)));
      if (this._els.colorWheel) this._requestColorWheelDraw();
    }

    // H18: Enter selects the focused light (toggles its membership in the
    // selection — pressing Enter on a sequence of lights builds up a
    // multi-selection, since keyboard navigation is inherently sequential and
    // there's no equivalent of holding Shift while clicking each item).
    // Space toggles the entity on/off ("press the button" convention). For
    // non-light targets (presets, canvas elements) the distinction doesn't
    // apply, so both keys activate.
    const isEnter = e.key === 'Enter';
    const isSpace = e.key === ' ' || e.key === 'Spacebar';
    if (isEnter || isSpace) {
      const target = path.find(n => n && n.classList && (
        n.classList.contains('light') ||
        n.classList.contains('color-preset') ||
        n.classList.contains('temp-preset') ||
        n.classList.contains('effect-preset') ||
        n.classList.contains('canvas-element')
      ));
      if (!target) return;
      e.preventDefault();
      if (target.classList.contains('light')) {
        const entity = target.dataset.entity;
        if (!entity) return;
        const toggleOnSingleTap = this._togglesOnSingleTap(entity);
        if (toggleOnSingleTap) {
          // Enter on an entity configured for single-tap toggling: mirror tap
          // and toggle just this entity.
          this._toggleEntity(entity);
        } else if (isSpace) {
          // Space → group action. If there's any selection at all, drive the
          // whole selection to a single on/off target (any-off → all on,
          // all-on → all off). Otherwise act on the focused entity. The
          // focused light doesn't need to be a member of the selection — the
          // selection is the operand.
          if (this._selectedLights.size > 0) {
            this._toggleSelection([...this._selectedLights]);
          } else {
            this._toggleEntity(entity);
          }
        } else if (this._isSelectableEntity(entity)) {
          // Enter → toggle this entity's membership in the selection.
          this._commitSelection(this._selectionAfterTap(entity, true));
        }
      } else if (target.classList.contains('color-preset')) {
        const rgbAttr = target.dataset.presetRgb;
        if (rgbAttr) {
          const rgb = rgbAttr.split(',').map(Number);
          if (rgb.length === 3 && rgb.every(Number.isFinite)) this._applyColorWheelSelection(rgb);
        } else if (target.dataset.presetColor) {
          const rgb = this._hexToRgb(target.dataset.presetColor);
          if (rgb) this._applyColorWheelSelection(rgb);
        }
      } else if (target.classList.contains('temp-preset')) {
        const k = parseInt(target.dataset.presetKelvin, 10);
        if (Number.isFinite(k)) this._applyTemperaturePreset(k);
      } else if (target.classList.contains('adaptive-preset')) {
        this._applyAdaptiveLighting();
      } else if (target.classList.contains('effect-preset')) {
        const effect = target.dataset.presetEffect;
        if (effect) this._applyEffectPreset(effect);
      } else if (target.classList.contains('canvas-element')) {
        const elementId = target.dataset.elementId;
        const el = (this._config.canvas_elements || []).find(c => c.id === elementId);
        if (el && el.tap_action) this._handleAction(el.tap_action, el);
      }
    }
    // Optional: movement with arrows if unlocked
    if ((!this._lockPositions || this._editPositionsMode) && this._selectedLights.size > 0) {
      const step = e.altKey ? 1 : 0.5; // fine control with Alt
      let moved = false;
      const delta = { x: 0, y: 0 };
      if (e.key === 'ArrowLeft') { delta.x = -step; moved = true; }
      if (e.key === 'ArrowRight') { delta.x = step; moved = true; }
      if (e.key === 'ArrowUp') { delta.y = -step; moved = true; }
      if (e.key === 'ArrowDown') { delta.y = step; moved = true; }
      if (moved) {
        e.preventDefault();
        this._selectedLights.forEach(entity => {
          const pos = this._config.positions[entity] || { x: 50, y: 50 };
          const nx = Math.max(0, Math.min(100, pos.x + delta.x));
          const ny = Math.max(0, Math.min(100, pos.y + delta.y));
          this._config.positions[entity] = { x: nx, y: ny };
        });
        this._smoothApplyPositions();
        this._saveHistory();
        if (this._editPositionsMode && this._editorId) {
          window.dispatchEvent(new CustomEvent('spatial-card-positions-changed', {
            detail: {
              editorId: this._editorId,
              positions: JSON.parse(JSON.stringify(this._config.positions)),
            },
          }));
        }
      }
    }
  }

  /** ---------- Pointer (unified mouse/touch/pen) ---------- */
  _onPointerDown(e) {
    if (!this._els.canvas) return;
    // Only respond to primary mouse button; touch/pen report button=0 as well.
    // Right-click (2) and middle-click (1) should not start drags or long-press
    // timers — `_handleCanvasContextMenu` handles right-click separately.
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // A second finger must not turn an armed hold into another selection.
    // Leave the multi-touch gesture to the browser.
    if (this._config.selection_shape==='hold_lasso' && this._selectionStart &&
        this._selectionPointerId!==e.pointerId) {
      this._cancelActiveInteractions();
      return;
    }
    if(this._floorplanSource&&(this._editPositionsMode||!this._lockPositions))return;
    if(e.target.closest?.('.controls-floating'))return;
    if((this._config.show_multi_select||this._els.controlsFloating&&this._config.floating_controls_hide_during_selection)&&
      this._floatingSelectionPointer==null&&(e.target.id==='canvas'||e.target.classList.contains('grid')||e.target.closest?.('.light'))){
      this._floatingSelectionPointer=e.pointerId;this._syncFloatingControls();
    }
    try { e.target.setPointerCapture?.(e.pointerId); } catch (_) { /* pointer may already be gone */ }

    const targetLight = e.target.closest('.light');
    if (targetLight) {
      const entity = targetLight.dataset.entity;
      const pointerType = e.pointerType || 'mouse';
      if (this._lockPositions && !this._editPositionsMode) {
        const additive = e.shiftKey || e.ctrlKey || e.metaKey || !!(this._config.show_multi_select&&this._multiSelect);
        // Single-tap toggling per config; a modifier-click on a light still
        // adds it to the selection so desktop keeps a click-based path.
        const toggleOnSingleTap = this._togglesOnSingleTap(entity) && !this._multiSelect && !(additive && entity.startsWith('light.'));
        if (this._longPressTimer) {
          clearTimeout(this._longPressTimer);
          this._longPressTimer = null;
        }
        this._longPressTriggered = false;
        const longPressDelay = pointerType === 'mouse' ? 650 : 500;
        this._longPressTimer = setTimeout(() => {
          this._longPressTimer = null;
          this._longPressTriggered = true;
          this._pendingTap = null;
          this._lastTap = null;
          if (pointerType !== 'mouse' && typeof navigator !== 'undefined' && navigator.vibrate) {
            navigator.vibrate(30);
          }
          this._openMoreInfo(entity);
        }, longPressDelay);
        if (pointerType === 'touch' || pointerType === 'pen') {
          this._pendingTap = {
            entity,
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            additive,
            pointerType,
            toggleOnSingleTap,
          };
        } else {
          if (toggleOnSingleTap) {
            const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
            const isRepeat = this._lastTap && this._lastTap.entity === entity && (now - this._lastTap.time) < 350;
            if (!isRepeat) {
              this._toggleEntity(entity);
            }
            this._lastTap = { entity, time: now };
            return;
          }
          if (this._isSelectableEntity(entity)) {
            this._commitSelection(this._selectionAfterTap(entity, additive));
          }
        }
        return;
      }

      if (!this._selectedLights.has(entity)) {
        const additive = e.shiftKey || e.ctrlKey || e.metaKey;
        const newSelection = new Set(this._selectedLights);
        if (!additive) newSelection.clear();
        newSelection.add(entity);
        this._commitSelection(newSelection);
      }

      this._pendingTap = null;
      if (this._longPressTimer) {
        clearTimeout(this._longPressTimer);
        this._longPressTimer = null;
      }
      this._longPressTriggered = false;

      // Begin drag
      const rect = this._els.canvas.getBoundingClientRect();
      this._dragState = {
        entity,
        startX: e.clientX,
        startY: e.clientY,
        initialLeft: parseFloat(targetLight.style.left),
        initialTop: parseFloat(targetLight.style.top),
        rect,
        moved: false,
      };
      targetLight.classList.add('dragging');
      // Pre-history snapshot if necessary
      this._saveHistory();
      return;
    }

    // Canvas element interaction (links, sensors, templates)
    const targetElement = e.target.closest('.canvas-element');
    if (targetElement) {
      const elementId = targetElement.dataset.elementId;
      const elConfig = this._config.canvas_elements?.find(el => el.id === elementId);
      if (!elConfig) return;
      const pointerType = e.pointerType || 'mouse';

      // In edit mode, allow dragging canvas elements
      if (this._editPositionsMode || !this._lockPositions) {
        this._pendingElementTap = null;
        if (this._elementLongPressTimer) { clearTimeout(this._elementLongPressTimer); this._elementLongPressTimer = null; }
        this._elementLongPressTriggered = false;
        const rect = this._els.canvas.getBoundingClientRect();
        this._dragState = {
          elementId,
          isCanvasElement: true,
          startX: e.clientX,
          startY: e.clientY,
          initialLeft: parseFloat(targetElement.style.left),
          initialTop: parseFloat(targetElement.style.top),
          rect,
          moved: false,
        };
        targetElement.classList.add('dragging');
        return;
      }

      // Normal mode: handle tap/hold/double-tap actions
      if (this._elementLongPressTimer) {
        clearTimeout(this._elementLongPressTimer);
        this._elementLongPressTimer = null;
      }
      this._elementLongPressTriggered = false;

      // Set up long press for hold_action
      if (elConfig.hold_action && elConfig.hold_action.action !== 'none') {
        const longPressDelay = pointerType === 'mouse' ? 650 : 500;
        this._elementLongPressTimer = setTimeout(() => {
          this._elementLongPressTimer = null;
          this._elementLongPressTriggered = true;
          this._pendingElementTap = null;
          if (pointerType !== 'mouse' && typeof navigator !== 'undefined' && navigator.vibrate) {
            navigator.vibrate(30);
          }
          this._handleAction(elConfig.hold_action, elConfig);
        }, longPressDelay);
      }

      if (pointerType === 'touch' || pointerType === 'pen') {
        this._pendingElementTap = {
          elementId,
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          pointerType,
        };
      } else {
        // Mouse: handle tap immediately on pointerdown for responsiveness
        // But defer to pointerup to allow long-press to take priority
        this._pendingElementTap = {
          elementId,
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          pointerType,
        };
      }
      return;
    }

    // Arm canvas rubber-band selection. The box is created lazily once the
    // pointer actually moves past a slop threshold, and the current selection
    // is only cleared then (or on a completed tap in _onPointerUp) — so a
    // touch the browser reclaims for scrolling (pointercancel) or a stray
    // brush on empty canvas no longer destroys a multi-selection outright.
    if (e.target.id === 'canvas' || e.target.classList.contains('grid')) {
      const rect = this._els.canvas.getBoundingClientRect();
      this._selectionStart = {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        clientX: e.clientX,
        clientY: e.clientY,
      };
      this._selectionPointerId = e.pointerId;
      this._holdLassoArmed=false;
      this._lassoPoints = this._config.selection_shape==='lasso'&&!this._editPositionsMode ? [{x:this._selectionStart.x,y:this._selectionStart.y}] : null;
      this._selectionModeAdditive = e.shiftKey || e.ctrlKey || e.metaKey || !!(this._config.show_multi_select&&this._multiSelect);
      this._selectionBase = this._selectionModeAdditive ? new Set(this._selectedLights) : null;

      // Touch: fresh gesture, no ownership decision yet.
      this._selectionTouchClaim = null;
      // A stationary hold claims the marquee before movement. In hybrid
      // mode it switches this gesture only to lasso; the next drag is a box.
      const hybrid=this._config.selection_shape==='hold_lasso'&&this._lockPositions&&!this._editPositionsMode;
      if (e.pointerType === 'touch' || e.pointerType === 'pen' || hybrid) {
        if (this._selectionHoldTimer) clearTimeout(this._selectionHoldTimer);
        const pointerId=e.pointerId;
        this._selectionHoldTimer = setTimeout(() => {
          this._selectionHoldTimer = null;
          this._activateSelectionHold(pointerId);
        }, 300);
      }
    }
  }

  _activateSelectionHold(pointerId) {
    if(!this._selectionStart||this._selectionPointerId!==pointerId||
       this._selectionTouchClaim==='scroll'||this._selectionBox)return false;
    this._selectionTouchClaim='select';
    const hybrid=this._config.selection_shape==='hold_lasso'&&this._lockPositions&&!this._editPositionsMode;
    if(hybrid){
      this._holdLassoArmed=true;
      this._lassoPoints=[{x:this._selectionStart.x,y:this._selectionStart.y}];
    }
    if(typeof navigator!=='undefined'&&navigator.vibrate)navigator.vibrate(15);
    this._selectionBox=this._makeSelectionOverlay();
    // In hybrid mode an accidental hold without drawing should be a no-op.
    // Preserve the prior selection until the user actually encloses lights.
    if(!hybrid&&!this._selectionModeAdditive&&this._selectedLights.size){
      this._selectedLights.clear();this.updateLights();
    }
    return true;
  }

  _onPointerMove(e) {
    if (this._pendingTap && e.pointerId === this._pendingTap.pointerId) {
      const dx = e.clientX - this._pendingTap.startX;
      const dy = e.clientY - this._pendingTap.startY;
      if (Math.hypot(dx, dy) > 12) {
        if (this._longPressTimer) {
          clearTimeout(this._longPressTimer);
          this._longPressTimer = null;
        }
        this._pendingTap = null;
        this._lastTap = null;
      }
    }

    // Cancel pending canvas element tap on movement
    if (this._pendingElementTap && e.pointerId === this._pendingElementTap.pointerId) {
      const dx = e.clientX - this._pendingElementTap.startX;
      const dy = e.clientY - this._pendingElementTap.startY;
      if (Math.hypot(dx, dy) > 12) {
        if (this._elementLongPressTimer) {
          clearTimeout(this._elementLongPressTimer);
          this._elementLongPressTimer = null;
        }
        this._pendingElementTap = null;
        this._lastElementTap = null;
      }
    }

    if (this._dragState) {
      e.preventDefault();
      if (this._raf) cancelAnimationFrame(this._raf);
      this._raf = requestAnimationFrame(() => {
        this._raf = null;
        if (!this._dragState) return;
        const { rect, startX, startY, initialLeft, initialTop } = this._dragState;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) this._dragState.moved = true;

        let xPercent = initialLeft + (dx / rect.width) * 100;
        let yPercent = initialTop + (dy / rect.height) * 100;
        const snapped = this._snapToGrid(xPercent, yPercent, e);
        xPercent = Math.max(0, Math.min(100, snapped.x));
        yPercent = Math.max(0, Math.min(100, snapped.y));

        // Handle both light entity dragging and canvas element dragging
        if (this._dragState.isCanvasElement) {
          const node = this.shadowRoot.querySelector(`.canvas-element[data-element-id="${CSS.escape(this._dragState.elementId)}"]`);
          if (node) {
            node.style.left = `${xPercent}%`;
            node.style.top = `${yPercent}%`;
          }
        } else {
          const node = this.shadowRoot.querySelector(`.light[data-entity="${CSS.escape(this._dragState.entity)}"]`);
          if (node) {
            node.style.left = `${xPercent}%`;
            node.style.top = `${yPercent}%`;
          }
        }
      });
      return;
    }

    // A drag that starts moving before the hold completes is either a page
    // scroll (browser will cancel us) or an immediate sideways marquee —
    // either way it's no longer a hold, so disarm the hold timer.
    if (this._selectionHoldTimer && this._selectionStart && e.pointerId === this._selectionPointerId) {
      const dxh = e.clientX - this._selectionStart.clientX;
      const dyh = e.clientY - this._selectionStart.clientY;
      if (Math.hypot(dxh, dyh) > (this._config.selection_shape==='hold_lasso'?5:10)) {
        clearTimeout(this._selectionHoldTimer);
        this._selectionHoldTimer = null;
      }
    }

    // Lazily materialize the rubber-band once the armed pointer commits to a
    // drag. Touch waits for the arbitration verdict (_handleCanvasTouchMove
    // / hold timer) — pointermoves flow for a beat before a declined gesture
    // is reclaimed by the scroller, and creating the box (which clears the
    // selection) during that window would wreck a plain scroll.
    if (!this._selectionBox && this._selectionStart && e.pointerId === this._selectionPointerId
        && (e.pointerType !== 'touch' || this._selectionTouchClaim === 'select')) {
      const dx = e.clientX - this._selectionStart.clientX;
      const dy = e.clientY - this._selectionStart.clientY;
      if (Math.hypot(dx, dy) > 5) {
        if(this._selectionHoldTimer){clearTimeout(this._selectionHoldTimer);this._selectionHoldTimer=null;}
        this._selectionBox = this._makeSelectionOverlay();
        if (!this._selectionModeAdditive && this._selectedLights.size > 0) {
          this._selectedLights.clear();
          this.updateLights();
        }
      }
    }

    if (this._selectionBox && this._selectionStart && e.pointerId === this._selectionPointerId) {
      e.preventDefault();
      const rect = this._els.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const left = Math.min(this._selectionStart.x, x);
      const top = Math.min(this._selectionStart.y, y);
      const width = Math.abs(x - this._selectionStart.x);
      const height = Math.abs(y - this._selectionStart.y);
      if(this._lassoPoints){
        if(!this._holdLassoArmed||this._lassoPoints.length>1||Math.hypot(x-this._selectionStart.x,y-this._selectionStart.y)>5)
          this._recordLassoPoint(x,y);
      }
      else Object.assign(this._selectionBox.style, {
        left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`,
      });
      // Box visuals track every move; the hit-testing + selection commit is
      // coalesced to one run per frame (it walks all lights with
      // getBoundingClientRect and can trigger the full update pipeline).
      this._pendingSelectionRect = { left, top, width, height };
      if (!this._selectionRaf) {
        this._selectionRaf = requestAnimationFrame(() => {
          this._selectionRaf = null;
          const r = this._pendingSelectionRect;
          this._pendingSelectionRect = null;
          if (r && this._selectionBox) this._applyMarqueeSelection(r);
        });
      }
    }
  }

  _onPointerUp(e) {
    try { e.target.releasePointerCapture?.(e.pointerId); } catch (_) { /* may not have capture */ }
    if (this._dragState) {
      if (this._dragState.isCanvasElement) {
        // Canvas element drag completion
        const { elementId, moved } = this._dragState;
        const node = this.shadowRoot.querySelector(`.canvas-element[data-element-id="${CSS.escape(elementId)}"]`);
        if (node) {
          node.classList.remove('dragging');
          const finalLeft = parseFloat(node.style.left);
          const finalTop = parseFloat(node.style.top);
          // Update the canvas element position in config
          const elConfig = this._config.canvas_elements?.find(el => el.id === elementId);
          if (elConfig) {
            elConfig.position = { x: finalLeft, y: finalTop };
          }
        }
        if (moved) {
          this._saveHistory();
          if (this._editPositionsMode && this._editorId) {
            window.dispatchEvent(new CustomEvent('spatial-card-positions-changed', {
              detail: {
                editorId: this._editorId,
                positions: JSON.parse(JSON.stringify(this._config.positions)),
                canvas_elements: JSON.parse(JSON.stringify(this._config.canvas_elements)),
              },
            }));
          }
        }
      } else {
        // Light entity drag completion
        const { entity, moved } = this._dragState;
        const node = this.shadowRoot.querySelector(`.light[data-entity="${CSS.escape(entity)}"]`);
        if (node) {
          node.classList.remove('dragging');
          const finalLeft = parseFloat(node.style.left);
          const finalTop = parseFloat(node.style.top);
          this._config.positions[entity] = { x: finalLeft, y: finalTop };
        }
        if (moved) {
          this._saveHistory();
          // Notify editor of position changes when in edit mode
          if (this._editPositionsMode && this._editorId) {
            window.dispatchEvent(new CustomEvent('spatial-card-positions-changed', {
              detail: {
                editorId: this._editorId,
                positions: JSON.parse(JSON.stringify(this._config.positions)),
              },
            }));
          }
        }
      }
      this._dragState = null;
    }

    if (this._selectionStart && e.pointerId === this._selectionPointerId) {
      if (this._selectionHoldTimer) {
        clearTimeout(this._selectionHoldTimer);
        this._selectionHoldTimer = null;
      }
      const wasScroll=this._selectionTouchClaim==='scroll';
      this._selectionTouchClaim = null;
      if (this._selectionBox) {
        // Rubber-band completed. Flush any hit-test still waiting on its
        // frame so the final selection matches the box the user released.
        if (this._selectionRaf) {
          cancelAnimationFrame(this._selectionRaf);
          this._selectionRaf = null;
        }
        const r=this._pendingSelectionRect;
        this._pendingSelectionRect=null;
        if(this._lassoPoints){
          const rect=this._els.canvas.getBoundingClientRect();
          this._recordLassoPoint(e.clientX-rect.left,e.clientY-rect.top,true);
        }
        this._applyMarqueeSelection(r);
        this._selectionBox.remove();
        this._selectionBox = null;
      } else if (wasScroll) {
        // Do not change selection when the gesture belonged to page scrolling.
      } else if (this._selectRoomAt(e.clientX,e.clientY)) {
        // Completed room tap, not a marquee or a light action.
      } else if (!this._selectionModeAdditive && this._selectedLights.size > 0) {
        // A completed tap on empty canvas deselects. This lives here (not in
        // pointerdown) so a scroll the browser reclaims mid-gesture — which
        // ends in pointercancel, never here — leaves the selection intact.
        this._selectedLights.clear();
        this.updateLights();
      }
      this._selectionStart = null;
      this._lassoPoints = null;
      this._holdLassoArmed=false;
      this._selectionPointerId = null;
      this._selectionBase = null;
      this._selectionModeAdditive = false;
    }

    if (this._longPressTimer) {
      clearTimeout(this._longPressTimer);
      this._longPressTimer = null;
    }

    if (this._pendingTap && e.pointerId === this._pendingTap.pointerId) {
      if (!this._longPressTriggered) {
        const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        const isTouch = this._pendingTap.pointerType === 'touch' || this._pendingTap.pointerType === 'pen';
        if (this._pendingTap.toggleOnSingleTap) {
          const isRepeat = this._lastTap && this._lastTap.entity === this._pendingTap.entity && (now - this._lastTap.time) < 350;
          if (!isRepeat) {
            this._toggleEntity(this._pendingTap.entity);
          }
          this._lastTap = { entity: this._pendingTap.entity, time: now };
        } else if (isTouch && !this._multiSelect && this._lastTap && this._lastTap.entity === this._pendingTap.entity && (now - this._lastTap.time) < 350) {
          this._toggleEntity(this._pendingTap.entity);
          this._lastTap = null;
        } else {
          if (isTouch) {
            this._lastTap = { entity: this._pendingTap.entity, time: now };
          } else {
            this._lastTap = null;
          }
          if (this._isSelectableEntity(this._pendingTap.entity)) {
            this._commitSelection(this._selectionAfterTap(this._pendingTap.entity, this._pendingTap.additive));
          }
        }
      }
      this._pendingTap = null;
    }

    this._longPressTriggered = false;

    // Handle canvas element tap
    if (this._elementLongPressTimer) {
      clearTimeout(this._elementLongPressTimer);
      this._elementLongPressTimer = null;
    }
    if (this._pendingElementTap && e.pointerId === this._pendingElementTap.pointerId) {
      if (!this._elementLongPressTriggered) {
        const elementId = this._pendingElementTap.elementId;
        const elConfig = this._config.canvas_elements?.find(el => el.id === elementId);
        if (elConfig) {
          const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
          const isDoubleTap = this._lastElementTap
            && this._lastElementTap.elementId === elementId
            && (now - this._lastElementTap.time) < 350;
          if (isDoubleTap && elConfig.double_tap_action && elConfig.double_tap_action.action !== 'none') {
            this._handleAction(elConfig.double_tap_action, elConfig);
            this._lastElementTap = null;
          } else {
            this._lastElementTap = { elementId, time: now };
            if (elConfig.tap_action && elConfig.tap_action.action !== 'none') {
              // For touch, defer tap to allow double-tap detection
              const isTouch = this._pendingElementTap.pointerType === 'touch' || this._pendingElementTap.pointerType === 'pen';
              if (isTouch && elConfig.double_tap_action && elConfig.double_tap_action.action !== 'none') {
                const tapConfig = elConfig;
                this._elementTapTimeout = setTimeout(() => {
                  // Only fire if no double-tap happened
                  if (this._lastElementTap && this._lastElementTap.elementId === elementId) {
                    this._handleAction(tapConfig.tap_action, tapConfig);
                    this._lastElementTap = null;
                  }
                }, 350);
              } else {
                this._handleAction(elConfig.tap_action, elConfig);
              }
            }
          }
        }
      }
      this._pendingElementTap = null;
    }
    this._elementLongPressTriggered = false;
    if(this._floatingSelectionPointer===e.pointerId){this._floatingSelectionPointer=null;this._syncFloatingControls();}
  }

  _onPointerCancel() {
    this._cancelActiveInteractions();
  }

  _handleCanvasDoubleClick(e) {
    // Canvas elements handle double-tap via _onPointerUp; prevent default dblclick
    const targetElement = e.target.closest('.canvas-element');
    if (targetElement) {
      e.preventDefault();
      return;
    }

    const targetLight = e.target.closest('.light');
    if (!targetLight) return;
    const entity = targetLight.dataset.entity;
    if (!entity) return;
    if(this._multiSelect)return;
    if (this._togglesOnSingleTap(entity)) {
      return;
    }
    e.preventDefault();
    this._toggleEntity(entity);
    this._lastTap = null;
  }

  /**
   * Decides who owns a touch drag that started on empty canvas. The canvas
   * is touch-action:auto in locked mode, so the browser must wait for this
   * non-passive listener's verdict on the first touchmove before it may
   * scroll — which makes the direction call OURS instead of the browser's
   * coarse pan-y heuristic (which reclaimed any drag with early vertical
   * movement, i.e. most box-selects). Rules:
   * - already claimed: keep preventDefault-ing ('select') or stay out of
   *   the way ('scroll');
   * - second finger before a claim: it's a pinch, decline;
   * - movement within ~22° of vertical: decline — the browser scrolls
   *   natively and fires pointercancel (selection untouched);
   * - anything else — the way humans actually draw selection boxes — is
   *   claimed, and the box can then travel in any direction, including
   *   straight down, without being reclaimed.
   * With canvas_touch_scroll off (or edit mode) the canvas is
   * touch-action:none; claim 'select' unconditionally so the marquee works
   * exactly as it did before this arbitration existed.
   */
  _handleCanvasTouchMove(e) {
    if (!this._selectionStart) return;
    if(this._config.selection_shape==='hold_lasso'&&e.touches.length>1){
      this._cancelActiveInteractions();
      return;
    }
    if (this._selectionTouchClaim === 'scroll') return;
    if (this._selectionTouchClaim === 'select') {
      e.preventDefault();
      return;
    }
    const touchScrollActive = this._config.canvas_touch_scroll && this._lockPositions && !this._editPositionsMode;
    if (!touchScrollActive) {
      if(this._config.selection_shape==='hold_lasso'&&this._selectionHoldTimer){
        const t=e.touches[0];
        if(t&&Math.hypot(t.clientX-this._selectionStart.clientX,t.clientY-this._selectionStart.clientY)>5){
          clearTimeout(this._selectionHoldTimer);this._selectionHoldTimer=null;
        }
      }
      this._selectionTouchClaim = 'select';
      e.preventDefault();
      return;
    }
    if (e.touches.length > 1) {
      this._selectionTouchClaim = 'scroll';
      return;
    }
    const t = e.touches[0];
    const dx = Math.abs(t.clientX - this._selectionStart.clientX);
    const dy = Math.abs(t.clientY - this._selectionStart.clientY);
    if (Math.hypot(dx, dy) < 4) return; // too early to judge the direction
    // Scroll only wins for near-vertical strokes (within ~22° of vertical);
    // anything shallower is a box-select. Scroll flicks are naturally close
    // to vertical, box drags rarely are.
    if (dy > dx * 2.5) {
      this._selectionTouchClaim = 'scroll';
      if (this._selectionHoldTimer) {
        clearTimeout(this._selectionHoldTimer);
        this._selectionHoldTimer = null;
      }
      return;
    }
    this._selectionTouchClaim = 'select';
    if (this._selectionHoldTimer) {
      clearTimeout(this._selectionHoldTimer);
      this._selectionHoldTimer = null;
    }
    if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(10);
    e.preventDefault();
  }

  _handleCanvasContextMenu(e) {
    // An armed hold-to-select marquee owns the gesture: Android fires
    // contextmenu from the same long-press (~500ms) that armed us at 300ms.
    if (this._selectionTouchClaim === 'select') {
      e.preventDefault();
      return;
    }
    // Canvas elements: prevent default context menu
    const targetElement = e.target.closest('.canvas-element');
    if (targetElement) {
      e.preventDefault();
      return;
    }

    const targetLight = e.target.closest('.light');
    if (!targetLight) return;
    const entity = targetLight.dataset.entity;
    if (!entity) return;
    e.preventDefault();
    // Cancel any long-press timer started by the matching pointerdown so the
    // long-press doesn't double-fire `_openMoreInfo` ~500ms after the contextmenu.
    if (this._longPressTimer) {
      clearTimeout(this._longPressTimer);
      this._longPressTimer = null;
    }
    this._longPressTriggered = false;
    this._pendingTap = null;
    this._openMoreInfo(entity);
    this._lastTap = null;
  }

  _cancelActiveInteractions() {
    this._floatingSelectionPointer=null;
    this._floatingControlDrag=null;this._floatingPanelPointer=null;
    this._syncFloatingControls();
    this._dragState = null;
    if (this.shadowRoot) {
      this.shadowRoot.querySelectorAll('.light.dragging').forEach(node => node.classList.remove('dragging'));
      this.shadowRoot.querySelectorAll('.canvas-element.dragging').forEach(node => node.classList.remove('dragging'));
    }
    // Clear canvas element interaction state
    if (this._elementLongPressTimer) {
      clearTimeout(this._elementLongPressTimer);
      this._elementLongPressTimer = null;
    }
    this._pendingElementTap = null;
    this._elementLongPressTriggered = false;
    if (this._elementTapTimeout) {
      clearTimeout(this._elementTapTimeout);
      this._elementTapTimeout = null;
    }
    if (this._selectionBox) {
      this._selectionBox.remove();
      this._selectionBox = null;
    }
    this._selectionStart = null;
    this._lassoPoints = null;
    this._holdLassoArmed=false;
    this._selectionPointerId = null;
    this._selectionBase = null;
    this._selectionModeAdditive = false;
    if (this._selectionRaf) {
      cancelAnimationFrame(this._selectionRaf);
      this._selectionRaf = null;
    }
    this._pendingSelectionRect = null;
    if (this._selectionHoldTimer) {
      clearTimeout(this._selectionHoldTimer);
      this._selectionHoldTimer = null;
    }
    this._selectionTouchClaim = null;
    if (this._longPressTimer) {
      clearTimeout(this._longPressTimer);
      this._longPressTimer = null;
    }
    this._pendingTap = null;
    this._longPressTriggered = false;
    // Color-wheel gesture state
    if (this._colorWheelLongPressTimer) {
      clearTimeout(this._colorWheelLongPressTimer);
      this._colorWheelLongPressTimer = null;
    }
    this._colorWheelLongPressed = false;
    this._colorWheelLongPressStart = null;
    this._colorWheelGesture = null;
    this._colorWheelActive = false;
    // A released gesture's preview is waiting for Home Assistant, not for the pointer: keep it.
    if (!this._gesturePreview?.committed) this._clearGesturePreview();
    this._suppressPresetClick = false;
    // H12: commit any pending slider value so end-of-gesture survives DOM rebuild.
    this._activeSliderGesture = null;
    if (this._pendingBrightness != null) this._handleBrightnessChange();
    if (this._pendingTemperature != null) this._handleTemperatureChange();
  }


  static normalizeSelectionZones(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.slice(0,500).flatMap(zone => {
      if (!zone || !Array.isArray(zone.points) || zone.points.length<3 || zone.points.length>500) return [];
      const points=zone.points.map(p=>Array.isArray(p)?{x:p[0],y:p[1]}:p);
      if (!points.every(p=>p && Number.isFinite(p.x) && Number.isFinite(p.y))) return [];
      return [{name:typeof zone.name==='string'?zone.name:'',points:points.map(({x,y})=>({x,y}))}];
    });
  }

  // Even-odd containment; include points exactly on an edge.
  static pointInSelectionPolygon(x,y,points) {
    if (!points || points.length<3) return false;
    let inside=false;
    for(let i=0,j=points.length-1;i<points.length;j=i++){
      const a=points[j],b=points[i],dx=b.x-a.x,dy=b.y-a.y;
      const cross=(x-a.x)*dy-(y-a.y)*dx;
      if(Math.abs(cross)<1e-7 && x>=Math.min(a.x,b.x)-1e-7 && x<=Math.max(a.x,b.x)+1e-7 &&
         y>=Math.min(a.y,b.y)-1e-7 && y<=Math.max(a.y,b.y)+1e-7) return true;
      if((a.y>y)!==(b.y>y) && x<(b.x-a.x)*(y-a.y)/(b.y-a.y)+a.x)inside=!inside;
    }
    return inside;
  }

  _isGroupSelectable(id) {
    return this._isSelectableEntity(id) && !(this._config.group_selection_exclusions || []).includes(id);
  }

  // Never send a group command that implicitly includes an excluded fixture.
  // Explicitly selecting an excluded individual light remains possible.
  _safeSelectionOperands(ids) {
    const excluded=new Set(this._config.group_selection_exclusions||[]);
    if(!excluded.size)return [...ids];
    const explicit=new Set(ids),out=new Set();
    const verified=(id,seen=new Set())=>{
      if(typeof id!=='string'||seen.has(id)||excluded.has(id)||!this._hass?.states?.[id])return false;
      const children=id.startsWith('light.')?this._knownLightGroupMembers(id):this._groupMembersOf(id);
      if(children===null)return true;
      if(!children.length)return !id.startsWith('light.')&&!id.startsWith('scene.');
      const next=new Set(seen);next.add(id);
      return children.every(child=>verified(child,next));
    };
    const visit=(id,ancestors=new Set(),direct=false)=>{
      if(ancestors.has(id)||(!direct&&excluded.has(id)))return;
      const children=id.startsWith('light.')?this._knownLightGroupMembers(id):this._groupMembersOf(id);
      const known=Array.isArray(children)&&children.length;
      if(!known){
        // Known group with unresolved membership: cannot prove protection.
        if(id.startsWith('light.')&&Array.isArray(children))return;
        if(id.startsWith('scene.'))return;
        out.add(id);return;
      }
      const unsafe=!children.every(child=>verified(child,new Set([id])));
      if(!unsafe){out.add(id);return;}
      // Scenes cannot be partially applied.
      if(!id.startsWith('light.'))return;
      const next=new Set(ancestors);next.add(id);
      for(const member of children)visit(member,next,false);
    };
    for(const id of explicit)visit(id,new Set(),true);
    return [...out];
  }


  // Flood the plan at bounded resolution. Four-connected cells cannot leak
  // diagonally across sampled walls. Only enclosed components count as rooms;
  // imported or manually authored polygons always take priority.
  static detectRoomCells(walls,width=160,height=160) {
    const cols=Math.max(20,Math.min(240,Math.round(width))),rows=Math.max(20,Math.min(240,Math.round(height)));
    const cells=new Int32Array(cols*rows);
    const at=(x,y)=>y*cols+x;
    for(const w of walls){
      const ax=w.x1*(cols-1)/100,ay=w.y1*(rows-1)/100,bx=w.x2*(cols-1)/100,by=w.y2*(rows-1)/100;
      if(![ax,ay,bx,by].every(Number.isFinite))continue;
      const steps=Math.max(1,Math.min(1500,Math.ceil(Math.hypot(bx-ax,by-ay)*2)));
      for(let i=0;i<=steps;i++){
        const x=Math.round(ax+(bx-ax)*i/steps),y=Math.round(ay+(by-ay)*i/steps);
        if(x>=0&&x<cols&&y>=0&&y<rows)cells[at(x,y)]=-1;
      }
    }
    const queue=new Int32Array(cells.length);let region=0;const rooms=[];
    for(let i=0;i<cells.length;i++){
      if(cells[i]!==0)continue;
      const id=++region;let start=0,end=1,edge=false,sx=0,sy=0;queue[0]=i;cells[i]=id;
      while(start<end){
        const k=queue[start++],x=k%cols,y=Math.floor(k/cols);sx+=x;sy+=y;
        if(!x||!y||x===cols-1||y===rows-1)edge=true;
        for(const n of [x>0?k-1:-1,x<cols-1?k+1:-1,y>0?k-cols:-1,y<rows-1?k+cols:-1]){
          if(n<0||cells[n]!==0)continue;cells[n]=id;queue[end++]=n;
        }
      }
      if(edge||end<9){for(let j=0;j<end;j++)cells[queue[j]]=-2;}
      else rooms.push({id,count:end,x:sx/end/(cols-1)*100,y:sy/end/(rows-1)*100});
    }
    const roomAt=(x,y)=>{
      if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||x>100||y<0||y>100)return 0;
      return Math.max(0,cells[at(Math.round(x*(cols-1)/100),Math.round(y*(rows-1)/100))]);
    };
    return {cells,cols,rows,rooms,roomAt};
  }

  _detectedRooms() {
    if(!this._config.auto_room_detection)return null;
    const p=this._config.floorplan_geometry;
    const walls=p?(()=>{const f=SpatialLightColorCard.importedPlanFrame(p);return p.walls.filter(w=>w.kind!=='railing').map(w=>{const a=f.percent(w.x1,w.y1),b=f.percent(w.x2,w.y2);return {x1:a.x,y1:a.y,x2:b.x,y2:b.y};});})():this._config.glow_walls;
    if(!walls?.length)return null;
    const rect=this._els.canvas?.getBoundingClientRect();
    const ratio=rect?.width&&rect?.height?rect.width/rect.height:1;
    const cols=180,rows=Math.max(40,Math.min(240,Math.round(cols/ratio)));
    const key=JSON.stringify([walls,cols,rows]);
    if(this._detectedRoomCache?.key!==key)this._detectedRoomCache={key,value:SpatialLightColorCard.detectRoomCells(walls,cols,rows)};
    return this._detectedRoomCache.value;
  }

  _roomSelectionZones() {
    const explicit=this._config.selection_zones||[];
    const p=this._config.floorplan_geometry;
    if(!p)return explicit;
    const {percent}=SpatialLightColorCard.importedPlanFrame(p);
    return [...explicit,...p.areas.map(a=>({name:a.name,points:a.points.map(v=>percent(v.x,v.y))}))];
  }

  _selectRoomAt(clientX,clientY) {
    if(!this._config.tap_room_to_select||this._editPositionsMode||!this._lockPositions)return false;
    const rect=this._els.canvas.getBoundingClientRect();
    if(!rect.width||!rect.height)return false;
    const x=(clientX-rect.left)/rect.width*100,y=(clientY-rect.top)/rect.height*100;
    const contains=SpatialLightColorCard.pointInSelectionPolygon;
    const area=p=>Math.abs(p.reduce((sum,a,i)=>{const b=p[(i+1)%p.length];return sum+a.x*b.y-a.y*b.x;},0));
    const zone=this._roomSelectionZones().filter(z=>contains(x,y,z.points)).sort((a,b)=>area(a.points)-area(b.points))[0];
    const auto=zone?null:this._detectedRooms(),region=auto?.roomAt(x,y);
    if(!zone&&!region)return false;
    const inside=new Set();
    for(const light of this.shadowRoot.querySelectorAll('.light')){
      const id=light.dataset.entity;
      if(!this._isGroupSelectable(id))continue;
      const r=light.getBoundingClientRect();
      const px=(r.left+r.width/2-rect.left)/rect.width*100,py=(r.top+r.height/2-rect.top)/rect.height*100;
      if(zone?contains(px,py,zone.points):auto.roomAt(px,py)===region)inside.add(id);
    }
    const current=this._selectedLights;
    const all=inside.size>0&&[...inside].every(id=>current.has(id));
    let target;
    if(this._selectionModeAdditive){
      target=new Set(current);
      for(const id of inside)all?target.delete(id):target.add(id);
    }else target=all&&inside.size===current.size?new Set():inside;
    this._commitSelection(target);
    return true;
  }

  _makeSelectionOverlay() {
    const box=document.createElement('div');
    box.className='selection-box';
    if(this._lassoPoints){
      box.classList.add('lasso-selection');
      box.innerHTML='<svg width="100%" height="100%" aria-hidden="true"><polygon fill="color-mix(in srgb, var(--accent-primary) 12%, transparent)" stroke="var(--accent-primary)" stroke-width="1.5" stroke-linejoin="round"/>'+
        (this._holdLassoArmed?'<circle class="lasso-ready" cx="'+this._selectionStart.x+'" cy="'+this._selectionStart.y+'" r="9" fill="none" stroke="var(--accent-primary)" stroke-width="2" stroke-dasharray="3 2"/>':'')+'</svg>';
      Object.assign(box.style,{left:'0',top:'0',width:'100%',height:'100%'});
    }else Object.assign(box.style,{left:this._selectionStart.x+'px',top:this._selectionStart.y+'px',width:'0px',height:'0px'});
    this._els.canvas.appendChild(box);
    return box;
  }

  _recordLassoPoint(x,y,force=false) {
    const points=this._lassoPoints;
    if(!points)return;
    const last=points[points.length-1];
    if(!force&&Math.hypot(x-last.x,y-last.y)<3)return;
    if(x===last.x&&y===last.y)return;
    if(points.length>=2048)this._lassoPoints=points.filter((_,i)=>i%2===0);
    this._lassoPoints.push({x,y});
    this._selectionBox?.querySelector('.lasso-ready')?.remove();
    const poly=this._selectionBox?.querySelector('polygon');
    if(poly)poly.setAttribute('points',this._lassoPoints.map(p=>p.x+','+p.y).join(' '));
  }

  _applyMarqueeSelection(rect) {
    if(this._lassoPoints){
      const points=this._lassoPoints;
      if(this._holdLassoArmed&&points.length<3)return;
      this._selectLightsWhere((x,y)=>SpatialLightColorCard.pointInSelectionPolygon(x,y,points));
    }else if(rect)this._selectLightsInBox(rect.left,rect.top,rect.width,rect.height);
  }

  _selectLightsInBox(left, top, width, height) {
    this._selectLightsWhere((x,y)=>x>=left&&x<=left+width&&y>=top&&y<=top+height);
  }

  _selectLightsWhere(contains) {
    const lights = this.shadowRoot.querySelectorAll('.light');
    const rect = this._els.canvas.getBoundingClientRect();
    const inside = new Set();
    lights.forEach(light => {
      const r = light.getBoundingClientRect();
      const cx = r.left - rect.left + r.width / 2;
      const cy = r.top - rect.top + r.height / 2;
      if (contains(cx,cy)) {
        if (this._isGroupSelectable(light.dataset.entity)) {
          inside.add(light.dataset.entity);
        }
      }
    });
    const target = this._selectionModeAdditive && this._selectionBase
      ? new Set([...this._selectionBase, ...inside])
      : inside;
    // The rubber-band calls this per frame; skip the full update pipeline
    // whenever the crossing set hasn't actually changed.
    if (target.size === this._selectedLights.size && [...target].every(id => this._selectedLights.has(id))) {
      return;
    }
    this._commitSelection(target);
  }

  _syncOverlayState() {
    const overlayActive = this._yamlModalOpen || this._moreInfoOpen || this._largeColorWheelOpen;
    this.classList.toggle('overlay-active', overlayActive);
  }

  /** ---------- Color control ---------- */
  _getScrollPosition() {
    if (typeof window === 'undefined') return { x: 0, y: 0 };
    const x = typeof window.scrollX === 'number' ? window.scrollX : window.pageXOffset || 0;
    const y = typeof window.scrollY === 'number' ? window.scrollY : window.pageYOffset || 0;
    return { x, y };
  }

  _getColorWheelColorAtEvent(e) {
    const canvas = this._els.colorWheel;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) * (canvas.width / rect.width);
    const y = (e.clientY - rect.top) * (canvas.height / rect.height);

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    // Clamp to canvas bounds — Firefox throws IndexSizeError when sx === width.
    const px = Math.max(0, Math.min(canvas.width - 1, Math.floor(x)));
    const py = Math.max(0, Math.min(canvas.height - 1, Math.floor(y)));
    let imageData;
    try { imageData = ctx.getImageData(px, py, 1, 1); }
    catch (_) { return null; }
    const [r, g, b, a] = imageData.data;
    if (a === 0) return null; // click outside painted area
    return [r, g, b];
  }

  _hexToRgb(hex) {
    if (!hex) return null;
    const h = hex.replace('#', '');
    if (h.length === 3) {
      return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16)];
    }
    if (h.length === 6) {
      return [parseInt(h.substring(0, 2), 16), parseInt(h.substring(2, 4), 16), parseInt(h.substring(4, 6), 16)];
    }
    return null;
  }

  _rgbDistance(a, b) {
    const dr = a[0] - b[0], dg = a[1] - b[1], db = a[2] - b[2];
    return Math.sqrt(dr * dr + dg * dg + db * db);
  }

  _getLiveColors() {
    const COLOR_TOLERANCE = SpatialLightColorCard.COLOR_TOLERANCE;
    const colors = [];
    const rgbModes = SpatialLightColorCard.RGB_COLOR_MODES;

    this._config.entities.forEach(id => {
      const st = this._hass?.states?.[id];
      if (!st || st.state !== 'on') return;
      if (!Array.isArray(st.attributes.rgb_color)) return;

      // Skip lights in temperature mode - their rgb_color is just the temp rendered as RGB
      const colorMode = st.attributes.color_mode;
      if (colorMode && !rgbModes.has(colorMode)) return;

      const rgb = [st.attributes.rgb_color[0], st.attributes.rgb_color[1], st.attributes.rgb_color[2]];

      // Deduplicate with tolerance against already-collected colors
      const isDupe = colors.some(c => this._rgbDistance(c.rgb, rgb) < COLOR_TOLERANCE);
      if (!isDupe) {
        const hex = '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join('');
        colors.push({ hex, rgb, entities: [id] });
      } else {
        // Add entity to the matching color's list
        const match = colors.find(c => this._rgbDistance(c.rgb, rgb) < COLOR_TOLERANCE);
        if (match) match.entities.push(id);
      }
    });
    return colors;
  }

  _getLiveTemperatures() {
    const TEMP_TOLERANCE = SpatialLightColorCard.TEMP_TOLERANCE;
    const temps = [];
    this._config.entities.forEach(id => {
      const st = this._hass?.states?.[id];
      if (!st || st.state !== 'on') return;
      const colorMode = st.attributes.color_mode;
      // Only include lights actually in temperature mode
      if (colorMode !== 'color_temp') return;
      const kelvin = st.attributes.color_temp_kelvin != null
        ? Math.round(Number(st.attributes.color_temp_kelvin))
        : (st.attributes.color_temp != null ? Math.round(1000000 / st.attributes.color_temp) : NaN);
      if (!Number.isFinite(kelvin)) return;

      const isDupe = temps.some(t => Math.abs(t.kelvin - kelvin) < TEMP_TOLERANCE);
      if (!isDupe) {
        temps.push({ kelvin, entities: [id] });
      } else {
        const match = temps.find(t => Math.abs(t.kelvin - kelvin) < TEMP_TOLERANCE);
        if (match) match.entities.push(id);
      }
    });
    return temps;
  }

  _replaceOrInsert(parent, selector, html, insertPosition = 'beforeend') {
    const existing = parent.querySelector(selector);
    if (html) {
      const temp = document.createElement('div');
      temp.innerHTML = html;
      const newEl = temp.firstElementChild;
      if (existing) {
        parent.replaceChild(newEl, existing);
      } else {
        parent.insertAdjacentHTML(insertPosition, html);
      }
    } else if (existing) {
      existing.remove();
    }
  }

  _refreshColorPresets() {
    if (!this.shadowRoot) return;

    const combinedHtml = this._renderPresetsContent();

    // Only replace DOM when content actually changed (prevents hover blink from DOM churn)
    if (combinedHtml !== this._lastPresetsHtml) {
      this._lastPresetsHtml = combinedHtml;
      const presetsAreas = this.shadowRoot.querySelectorAll('.presets-area');
      presetsAreas.forEach(area => {
        area.innerHTML = area.closest('.controls-below.mobile-centered') ? this._renderPresetsContent(true) : combinedHtml;
        const row = area.closest('.presets-row');
        if (row) row.classList.toggle('has-presets', !!combinedHtml);
      });
      this._bindPresetHandlers();
      this._refreshEffectPresetIcons();
      requestAnimationFrame(() => this._updateSeparatorVisibility());
    }
  }

  _refreshEffectPresetIcons() {
    if (!this.shadowRoot || !this._hass) return;
    this.shadowRoot.querySelectorAll('.effect-preset ha-icon').forEach(iconEl => {
      if (iconEl.hass !== this._hass) iconEl.hass = this._hass;
    });
  }

  _highlightEntities(entityList) {
    if (!this.shadowRoot) return;
    this.shadowRoot.querySelectorAll('.light.preset-highlight').forEach(l => l.classList.remove('preset-highlight'));
    if (!entityList) return;
    const entities = typeof entityList === 'string' ? entityList.split(',') : entityList;
    entities.forEach(id => {
      const el = this.shadowRoot.querySelector(`.light[data-entity="${CSS.escape(id)}"]`);
      if (el) el.classList.add('preset-highlight');
    });
  }

  _bindPresetHighlight(el) {
    const entities = el.dataset.presetEntities;
    if (!entities) return;

    // Desktop: hover (use pointer events with pointerType check to avoid
    // synthetic mouse events fired by mobile browsers after touch taps)
    el.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') this._highlightEntities(entities); });
    el.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') this._highlightEntities(null); });

    // Mobile: long-press (300ms) to highlight, release to clear
    // Uses document-level listeners so highlight clears even if DOM is replaced mid-touch
    let holdTimer = null;
    let clearHighlight = null;
    el.addEventListener('pointerdown', (e) => {
      // A new gesture is starting: any suppress flag left over from a prior
      // preview (whose click never fired, e.g. finger moved) is stale.
      this._suppressPresetClick = false;
      if (e.pointerType === 'mouse') return; // handled by pointerenter
      // Clean up any leftover listeners from a prior interaction
      if (clearHighlight) {
        document.removeEventListener('pointerup', clearHighlight);
        document.removeEventListener('pointercancel', clearHighlight);
      }
      holdTimer = setTimeout(() => {
        holdTimer = null;
        // The gesture is now a preview, not a tap: swallow the click that
        // fires when the finger lifts so inspecting never applies the preset.
        this._suppressPresetClick = true;
        this._highlightEntities(entities);
        if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(15);
      }, 300);
      clearHighlight = () => {
        if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
        this._highlightEntities(null);
        document.removeEventListener('pointerup', clearHighlight);
        document.removeEventListener('pointercancel', clearHighlight);
        clearHighlight = null;
      };
      document.addEventListener('pointerup', clearHighlight);
      document.addEventListener('pointercancel', clearHighlight);
    });
  }

  _bindPresetHandlers() {
    if (!this.shadowRoot) return;
    this.shadowRoot.querySelectorAll('.color-preset').forEach(el => {
      if (el._presetBound) return;
      el._presetBound = true;
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this._suppressPresetClick) { this._suppressPresetClick = false; return; }
        const rgbAttr = el.dataset.presetRgb;
        let rgb;
        if (rgbAttr) {
          rgb = rgbAttr.split(',').map(Number);
        } else {
          rgb = this._hexToRgb(el.dataset.presetColor);
        }
        if (rgb) this._applyColorWheelSelection(rgb);
      });
      this._bindPresetHighlight(el);
    });
    this.shadowRoot.querySelectorAll('.temp-preset').forEach(el => {
      if (el._presetBound) return;
      el._presetBound = true;
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this._suppressPresetClick) { this._suppressPresetClick = false; return; }
        const kelvin = parseInt(el.dataset.presetKelvin, 10);
        if (Number.isFinite(kelvin)) this._applyTemperaturePreset(kelvin);
      });
      this._bindPresetHighlight(el);
    });
    this.shadowRoot.querySelectorAll('.effect-preset').forEach(el => {
      if (el._presetBound) return;
      el._presetBound = true;
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this._suppressPresetClick) { this._suppressPresetClick = false; return; }
        if (el.classList.contains('adaptive-preset')) { this._applyAdaptiveLighting(); return; }
        const effectName = el.dataset.presetEffect;
        if (effectName) this._applyEffectPreset(effectName);
      });
      this._bindPresetHighlight(el);
    });
  }

  _getActivePresetColor() {
    const controlled = this._getControlledEntities();
    if (controlled.length === 0) return null;

    const rgbModes = new Set(['hs', 'rgb', 'xy', 'rgbw', 'rgbww']);
    // When nothing selected, check ALL entities for unanimity; when selected, check only selected
    const entitiesToCheck = this._selectedLights.size > 0
      ? controlled
      : this._config.entities;

    let referenceRgb = null;
    let anyRgbOn = false;

    for (const id of entitiesToCheck) {
      const st = this._hass?.states?.[id];
      if (!st || st.state !== 'on') continue;
      const colorMode = st.attributes.color_mode;
      if (colorMode && !rgbModes.has(colorMode)) continue;
      if (!Array.isArray(st.attributes.rgb_color)) continue;
      anyRgbOn = true;
      const rgb = st.attributes.rgb_color;
      if (!referenceRgb) {
        referenceRgb = rgb;
      } else if (this._rgbDistance(referenceRgb, rgb) >= SpatialLightColorCard.COLOR_TOLERANCE) {
        return null;
      }
    }
    if (!anyRgbOn || !referenceRgb) return null;
    return referenceRgb;
  }

  _getActivePresetTemp() {
    const controlled = this._getControlledEntities();
    if (controlled.length === 0) return null;

    const entitiesToCheck = this._selectedLights.size > 0
      ? controlled
      : this._config.entities;

    let referenceKelvin = null;
    let anyTempOn = false;

    for (const id of entitiesToCheck) {
      const st = this._hass?.states?.[id];
      if (!st || st.state !== 'on') continue;
      if (st.attributes.color_mode !== 'color_temp') continue;
      const kelvin = st.attributes.color_temp_kelvin != null
        ? Math.round(Number(st.attributes.color_temp_kelvin))
        : (st.attributes.color_temp != null ? Math.round(1000000 / st.attributes.color_temp) : NaN);
      if (!Number.isFinite(kelvin)) continue;
      anyTempOn = true;
      if (referenceKelvin === null) {
        referenceKelvin = kelvin;
      } else if (Math.abs(referenceKelvin - kelvin) >= SpatialLightColorCard.TEMP_TOLERANCE) {
        return null;
      }
    }
    if (!anyTempOn || referenceKelvin === null) return null;
    return referenceKelvin;
  }

  _renderColorPresets() {
    const configPresets = this._config.color_presets || [];
    const showLive = !!this._config.show_live_colors;

    // Always fetch live colors for entity matching (config presets need it too for highlight)
    const allLiveColors = this._getLiveColors();

    // Deduplicate live colors against config presets using RGB distance tolerance
    const TOL = SpatialLightColorCard.COLOR_TOLERANCE;
    const configRgbs = configPresets.map(c => this._hexToRgb(c)).filter(Boolean);
    const filteredLive = showLive
      ? allLiveColors.filter(lc => !configRgbs.some(cr => this._rgbDistance(cr, lc.rgb) < TOL))
      : [];

    if (configPresets.length === 0 && filteredLive.length === 0) return '';

    const isValidColor = (c) => /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(c);
    const activeRgb = this._getActivePresetColor();

    let html = '';
    configPresets.forEach(color => {
      if (!isValidColor(color)) return;
      const rgb = this._hexToRgb(color);
      const matchingEntities = rgb ? allLiveColors
        .filter(lc => this._rgbDistance(lc.rgb, rgb) < TOL)
        .flatMap(lc => lc.entities) : [];
      const entitiesAttr = matchingEntities.length ? ` data-preset-entities="${matchingEntities.join(',')}"` : '';
      const isActive = activeRgb && rgb && this._rgbDistance(rgb, activeRgb) < TOL;
      html += `<div class="color-preset${isActive ? ' active' : ''}" data-preset-color="${color}"${entitiesAttr} style="--preset-color:${color};" title="${color}" tabindex="0" role="button" aria-label="Set color ${color}${isActive ? ', active' : ''}"></div>`;
    });
    filteredLive.forEach(lc => {
      const isActive = activeRgb && this._rgbDistance(lc.rgb, activeRgb) < TOL;
      html += `<div class="color-preset${isActive ? ' active' : ''}" data-preset-color="${lc.hex}" data-preset-rgb="${lc.rgb.join(',')}" data-preset-entities="${lc.entities.join(',')}" style="--preset-color:${lc.hex};" title="${lc.hex}" tabindex="0" role="button" aria-label="Set color ${lc.hex}${isActive ? ', active' : ''}"></div>`;
    });

    return html;
  }

  _kelvinToRgb(kelvin) {
    // Tanner Helland approximation — accurate enough for a UI swatch.
    if (!Number.isFinite(kelvin) || kelvin <= 0) return [255, 169, 0]; // fallback warm
    // Clamp to the formula's domain of validity. Outside this range the
    // approximation produces NaN (log of negatives) or wildly inaccurate values.
    const k = Math.max(1000, Math.min(40000, kelvin));
    const temp = k / 100;
    let r, g, b;
    if (temp <= 66) {
      r = 255;
      g = 99.4708025861 * Math.log(temp) - 161.1195681661;
      b = temp <= 19 ? 0 : 138.5177312231 * Math.log(temp - 10) - 305.0447927307;
    } else {
      r = 329.698727446 * Math.pow(temp - 60, -0.1332047592);
      g = 288.1221695283 * Math.pow(temp - 60, -0.0755148492);
      b = 255;
    }
    return [Math.max(0, Math.min(255, Math.round(r))),
            Math.max(0, Math.min(255, Math.round(g))),
            Math.max(0, Math.min(255, Math.round(b)))];
  }

  _renderTemperaturePresets() {
    if (!this._config.show_live_colors) return '';
    const temps = this._getLiveTemperatures();
    if (temps.length === 0) return '';

    const activeKelvin = this._getActivePresetTemp();

    let html = '';
    temps.forEach(t => {
      const rgb = this._kelvinToRgb(t.kelvin);
      const hex = '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join('');
      const entities = t.entities.join(',');
      const isActive = activeKelvin !== null && Math.abs(t.kelvin - activeKelvin) < SpatialLightColorCard.TEMP_TOLERANCE;
      html += `<div class="temp-preset${isActive ? ' active' : ''}" data-preset-kelvin="${t.kelvin}" data-preset-entities="${entities}" style="--preset-color:${hex};" title="${t.kelvin}K" tabindex="0" role="button" aria-label="Set color temperature ${t.kelvin} Kelvin${isActive ? ', active' : ''}"><span class="temp-label">${t.kelvin}K</span></div>`;
    });

    return html;
  }

  _getAvailableEffects() {
    const presets = this._config.effect_presets;
    if (!presets || presets.length === 0) return [];

    // "selected" means the user explicitly selected lights (not just default_entity)
    const hasSelection = this._selectedLights.size > 0;
    const pool = hasSelection ? [...this._selectedLights] : (this._config.entities || []);
    if (pool.length === 0) return [];

    // Collect effect_list from each entity in the full pool
    const entityEffectSets = new Map(); // entity_id -> Set of effects
    for (const id of pool) {
      const st = this._hass?.states?.[id];
      if (!st) continue;
      const effectList = st.attributes.effect_list;
      if (!Array.isArray(effectList)) continue;
      entityEffectSets.set(id, new Set(effectList));
    }

    // If no entities have effect_list, show nothing
    if (entityEffectSets.size === 0) return [];

    // Global filter mode
    const globalMode = hasSelection
      ? (this._config.effect_filter_selected || 'all')
      : (this._config.effect_filter_default || 'any');

    return presets.filter(preset => {
      const presetLights = preset.lights && preset.lights.length > 0 ? preset.lights : null;

      // Prerequisite: if preset has a lights restriction, at least one
      // restricted light must be in the pool for the effect to be relevant
      if (presetLights && !pool.some(id => presetLights.includes(id))) return false;

      // Determine effective filter mode: per-preset override > global
      const presetFilterKey = hasSelection ? 'filter_selected' : 'filter_default';
      const effectiveMode = preset[presetFilterKey] || globalMode;

      // Visibility is always checked against the full pool (all selected,
      // or all card entities). The lights restriction only gates relevance
      // (prerequisite above) and controls which lights get the effect applied.
      const checkIds = [...pool];

      // Count how many check-lights actually support this effect
      const supporting = checkIds.filter(id => {
        const effects = entityEffectSets.get(id);
        return effects && effects.has(preset.effect);
      });

      if (effectiveMode === 'all') {
        return supporting.length === checkIds.length;
      }
      return supporting.length > 0;
    });
  }

  _getActivePresetEffect() {
    const controlled = this._getControlledEntities();
    if (controlled.length === 0) return null;

    const entitiesToCheck = this._selectedLights.size > 0
      ? controlled
      : this._config.entities;

    let referenceEffect = null;
    let anyEffectOn = false;

    for (const id of entitiesToCheck) {
      const st = this._hass?.states?.[id];
      if (!st || st.state !== 'on') continue;
      const effect = st.attributes.effect;
      if (!effect) continue;
      anyEffectOn = true;
      if (!referenceEffect) {
        referenceEffect = effect;
      } else if (referenceEffect !== effect) {
        return null;
      }
    }
    if (!anyEffectOn || !referenceEffect) return null;
    return referenceEffect;
  }

  /** ---------- Power toggle (controlled lights on/off) ---------- */

  /**
   * On/off state of the toggleable subset of `controlled` (available lights,
   * switches, input_booleans): 'on' when all are on, 'off' when none are,
   * 'mixed' otherwise, 'none' when nothing is toggleable.
   */
  _getPowerState(controlled) {
    const toggleable = (controlled || []).filter(id => {
      const [d] = id.split('.');
      return (d === 'light' || d === 'switch' || d === 'input_boolean') && this._isEntityAvailable(id);
    });
    if (toggleable.length === 0) return { toggleable, state: 'none' };
    const onCount = toggleable.filter(id => this._hass?.states?.[id]?.state === 'on').length;
    const state = onCount === 0 ? 'off' : (onCount === toggleable.length ? 'on' : 'mixed');
    return { toggleable, state };
  }

  /** Accessible name doubling as tooltip: says what a press will do. */
  _powerToggleLabel(power) {
    if (power.state === 'none') return 'Nothing to turn on or off';
    // Mirrors _toggleSelection: any off → everything on; all on → all off.
    const turnOn = power.state !== 'on';
    const n = power.toggleable.length;
    if (n === 1) {
      const st = this._hass?.states?.[power.toggleable[0]];
      return `Turn ${turnOn ? 'on' : 'off'} ${st?.attributes?.friendly_name || power.toggleable[0]}`;
    }
    return `Turn ${turnOn ? 'on' : 'off'} ${n} lights`;
  }

  _powerTogglePressed(power) {
    return power.state === 'on' ? 'true' : (power.state === 'mixed' ? 'mixed' : 'false');
  }

  _renderPowerToggle(controlContext) {
    if (!this._config.show_power_button) return '';
    const power = this._getPowerState(controlContext?.controlled || []);
    const label = this._escapeHtml(this._powerToggleLabel(power));
    const disabled = power.state === 'none' ? ' disabled' : '';
    return `<button type="button" class="power-toggle ${power.state}" id="powerToggle" aria-label="${label}" title="${label}" aria-pressed="${this._powerTogglePressed(power)}"${disabled}><ha-icon icon="mdi:power" data-icon="mdi:power"></ha-icon></button>`;
  }

  /** In-place sync (called from _updateControlValues on every relevant change). */
  _updatePowerToggle(controlled) {
    const el = this._els.powerToggle;
    if (!el) return;
    const power = this._getPowerState(controlled || []);
    ['on', 'off', 'mixed', 'none'].forEach(s => el.classList.toggle(s, power.state === s));
    el.disabled = power.state === 'none';
    el.setAttribute('aria-pressed', this._powerTogglePressed(power));
    const label = this._powerToggleLabel(power);
    if (el.getAttribute('aria-label') !== label) {
      el.setAttribute('aria-label', label);
      el.title = label;
    }
  }

  /** ---------- Adaptive Lighting (basnijholt/adaptive-lighting) ---------- */

  /**
   * Find the main switches of the Adaptive Lighting custom integration. Each
   * AL config entry creates `switch.adaptive_lighting_<name>` plus three
   * sub-switches (sleep_mode / adapt_brightness / adapt_color); only the
   * main switch exposes a `configuration` attribute (with the managed
   * `lights` list) and accepts the apply/set_manual_control services.
   * Static so the editor can reuse it for its switch datalist.
   */
  static findAdaptiveSwitches(hass) {
    const states = hass && hass.states;
    if (!states) return [];
    const subPrefixes = [
      'switch.adaptive_lighting_sleep_mode_',
      'switch.adaptive_lighting_adapt_brightness_',
      'switch.adaptive_lighting_adapt_color_',
    ];
    const found = [];
    for (const id of Object.keys(states)) {
      if (!id.startsWith('switch.')) continue;
      if (subPrefixes.some(p => id.startsWith(p))) continue;
      const conf = states[id].attributes && states[id].attributes.configuration;
      // Attribute check catches renamed entities; the name-prefix fallback
      // covers AL versions that don't expose `configuration`.
      if ((conf && Array.isArray(conf.lights)) || id.startsWith('switch.adaptive_lighting_')) {
        found.push(id);
      }
    }
    return found;
  }

  /**
   * Cached wrapper — the set of AL config entries changes rarely. An empty
   * result is retried at most every 30 s: after an HA restart the card often
   * renders before the AL integration has created its switches.
   */
  _getAdaptiveLightingSwitches() {
    if (this._alSwitchCache && this._alSwitchCache.length > 0) return this._alSwitchCache;
    const now = Date.now();
    if (this._alSwitchCache && now - (this._alScanTs || 0) < 30000) return this._alSwitchCache;
    const found = SpatialLightColorCard.findAdaptiveSwitches(this._hass);
    if (this._hass?.states) { this._alSwitchCache = found; this._alScanTs = now; }
    return found;
  }

  /**
   * Resolve the AL switch to act through plus its managed/manual light sets,
   * or null when the adaptive preset should not exist: disabled by config,
   * integration absent, or ambiguous (several AL switches, none configured,
   * none overlapping this card's lights).
   */
  _getAdaptiveLightingContext() {
    const al = this._config.adaptive_lighting;
    if (!al || al.enabled === false || !this._hass) return null;
    let switchId = al.switch;
    if (!switchId) {
      const detected = this._getAdaptiveLightingSwitches();
      if (detected.length === 0) return null;
      if (detected.length === 1) {
        switchId = detected[0];
      } else {
        // Several AL config entries: pick the switch managing the most of
        // this card's lights.
        const cardLights = new Set((this._config.entities || []).filter(id => id.startsWith('light.')));
        let best = null;
        let bestOverlap = 0;
        for (const id of detected) {
          const lights = this._hass.states[id]?.attributes?.configuration?.lights;
          if (!Array.isArray(lights)) continue;
          const overlap = lights.filter(l => cardLights.has(l)).length;
          if (overlap > bestOverlap) { best = id; bestOverlap = overlap; }
        }
        if (!best) return null;
        switchId = best;
      }
    }
    const st = this._hass.states[switchId];
    if (!st) return null;
    const attrs = st.attributes || {};
    const configLights = (attrs.configuration && Array.isArray(attrs.configuration.lights))
      ? new Set(attrs.configuration.lights)
      : null;
    const manualControl = new Set(Array.isArray(attrs.manual_control) ? attrs.manual_control : []);
    this._alSwitchId = switchId; // lets _isRelevantHassChange watch the switch
    return { switchId, configLights, manualControl, isOn: st.state === 'on' };
  }

  /** Lights the adaptive preset would act on right now (selection or all). */
  _getAdaptiveTargets() {
    const pool = this._selectedLights.size > 0
      ? [...this._selectedLights]
      : [...(this._config.entities || [])];
    return pool.filter(id => id.startsWith('light.') && this._isEntityAvailable(id));
  }

  /** True when every target is currently being adapted by the switch. */
  _isAdaptiveActive(ctx, targets) {
    return !!ctx && ctx.isOn && !!ctx.configLights && targets.length > 0
      && targets.every(id => ctx.configLights.has(id) && !ctx.manualControl.has(id));
  }

  _renderAdaptivePreset() {
    const ctx = this._getAdaptiveLightingContext();
    if (!ctx) return '';
    const al = this._config.adaptive_lighting;
    const targets = this._getAdaptiveTargets();
    if (targets.length === 0) return '';
    // "Active" = every target is under adaptive control right now: the AL
    // switch is on, manages the light, and hasn't flagged it as manually
    // controlled. Without the configuration attribute (old AL versions)
    // membership is unknowable, so never show active. The button is a
    // toggle: pressing it while active pauses adaptation for the targets.
    const isActive = this._isAdaptiveActive(ctx, targets);
    // Hover/long-press highlights the card lights being adapted right now.
    let highlight = [];
    if (ctx.isOn && ctx.configLights) {
      highlight = (this._config.entities || []).filter(id =>
        ctx.configLights.has(id)
        && !ctx.manualControl.has(id)
        && this._hass?.states?.[id]?.state === 'on');
    }
    const name = this._escapeHtml(al.name);
    const title = isActive ? `${name} lighting is on — press to pause` : `${name} lighting — press to enable`;
    const entitiesAttr = highlight.length ? ` data-preset-entities="${this._escapeHtml(highlight.join(','))}"` : '';
    return `<div class="effect-preset adaptive-preset${isActive ? ' active' : ''}"${entitiesAttr} title="${title}" tabindex="0" role="button" aria-pressed="${isActive ? 'true' : 'false'}" aria-label="${name} lighting"><ha-icon icon="${this._escapeHtml(al.icon)}"></ha-icon><span class="effect-label">${name}</span></div>`;
  }

  /**
   * Toggle adaptive control of the target lights.
   *
   * Inactive → enable: un-flag them as manually controlled (so the switch
   * resumes adapting the lights it manages) and call adaptive_lighting.apply
   * so the current adaptive brightness/color land immediately — lights
   * outside the switch's managed set get a one-shot adaptation.
   *
   * Active (every target adapted) → pause: flag them as manually controlled,
   * which is exactly what AL does itself when a light is adjusted by hand.
   * They hold their current values until pressed again (or turned off and
   * on, which AL treats as a reset).
   */
  _applyAdaptiveLighting() {
    const ctx = this._getAdaptiveLightingContext();
    if (!ctx || !this._hass) return;
    const al = this._config.adaptive_lighting;
    const targets = this._getAdaptiveTargets();
    if (targets.length === 0) return;
    this._captureUndo('adaptive', targets);

    if (this._isAdaptiveActive(ctx, targets)) {
      this._svc('adaptive_lighting', 'set_manual_control', {
        entity_id: ctx.switchId,
        lights: targets,
        manual_control: true,
      }).catch(err => console.warn('[spatial-light-card] adaptive_lighting.set_manual_control failed:', err));
      const who = targets.length === 1
        ? (this._hass.states?.[targets[0]]?.attributes?.friendly_name || targets[0])
        : `${targets.length} lights`;
      this._announce(`${al.name} lighting paused for ${who}`);
      return;
    }

    if (al.clear_manual_control) {
      // set_manual_control only means something for lights the switch
      // manages; filter when the managed set is known.
      const managed = ctx.configLights ? targets.filter(id => ctx.configLights.has(id)) : targets;
      if (managed.length > 0) {
        this._svc('adaptive_lighting', 'set_manual_control', {
          entity_id: ctx.switchId,
          lights: managed,
          manual_control: false,
        }).catch(err => console.warn('[spatial-light-card] adaptive_lighting.set_manual_control failed:', err));
      }
    }

    const data = {
      entity_id: ctx.switchId,
      lights: targets,
      turn_on_lights: al.turn_on_lights,
      adapt_brightness: al.adapt_brightness,
      adapt_color: al.adapt_color,
      prefer_rgb_color: al.prefer_rgb_color,
    };
    if (al.transition != null) data.transition = al.transition;
    this._svc('adaptive_lighting', 'apply', data)
      .catch(err => console.warn('[spatial-light-card] adaptive_lighting.apply failed:', err));

    this._announceApplied(`${al.name} lighting`, targets);
  }

  _renderEffectPresets() {
    const available = this._getAvailableEffects();
    if (available.length === 0) return '';

    const activeEffect = this._getActivePresetEffect();

    // Find which entities currently have each effect active (for highlighting)
    const effectEntities = {};
    for (const id of this._config.entities) {
      const st = this._hass?.states?.[id];
      if (!st || st.state !== 'on') continue;
      const eff = st.attributes.effect;
      if (!eff) continue;
      if (!effectEntities[eff]) effectEntities[eff] = [];
      effectEntities[eff].push(id);
    }

    let html = '';
    available.forEach(preset => {
      const isActive = activeEffect && activeEffect === preset.effect;
      let entities = effectEntities[preset.effect] || [];
      // Only highlight entities within the preset's lights restriction
      if (preset.lights && preset.lights.length > 0) {
        const allowed = new Set(preset.lights);
        entities = entities.filter(id => allowed.has(id));
      }
      const entitiesAttr = entities.length ? ` data-preset-entities="${entities.join(',')}"` : '';
      const escapedEffect = this._escapeHtml(preset.effect);
      html += `<div class="effect-preset${isActive ? ' active' : ''}" data-preset-effect="${escapedEffect}" data-preset-icon="${this._escapeHtml(preset.icon)}"${entitiesAttr} title="${escapedEffect}" tabindex="0" role="button" aria-label="Effect ${escapedEffect}${isActive ? ', active' : ''}"><ha-icon icon="${this._escapeHtml(preset.icon)}"></ha-icon><span class="effect-label">${escapedEffect}</span></div>`;
    });

    return html;
  }


  // A group preset is a state map for an exact, explicitly selected set of
  // light entities. Do not expand it to other lights or dispatch via a scene.
  _normalizeGroupPresets(raw, entities) {
    if (!Array.isArray(raw)) return [];
    const allowed = new Set(entities);
    return raw.flatMap(preset => {
      if (!preset || typeof preset.name !== 'string' || !preset.name.trim() ||
          !preset.states || typeof preset.states !== 'object' || Array.isArray(preset.states)) return [];
      const entries = Object.entries(preset.states);
      if (entries.length < 2) return [];
      const clean = {};
      for (const [id, value] of entries) {
        if (!/^light\.[a-z0-9_]+$/.test(id) || !allowed.has(id) || !value ||
            typeof value !== 'object' || Array.isArray(value)) return [];
        if (!Object.keys(value).every(k => ['state','brightness','rgb_color','color_temp_kelvin'].includes(k))) return [];
        const state = value.state ?? 'on';
        if (state !== 'on' && state !== 'off') return [];
        if (state === 'off') {
          if (Object.keys(value).some(k => k !== 'state')) return [];
          clean[id] = {state};
          continue;
        }
        const data = {state};
        if ('brightness' in value) {
          if (!Number.isInteger(value.brightness) || value.brightness < 1 || value.brightness > 255) return [];
          data.brightness = value.brightness;
        }
        if ('rgb_color' in value && 'color_temp_kelvin' in value) return [];
        if ('rgb_color' in value) {
          if (!Array.isArray(value.rgb_color) || value.rgb_color.length !== 3 ||
              !value.rgb_color.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) return [];
          data.rgb_color = [...value.rgb_color];
        }
        if ('color_temp_kelvin' in value) {
          if (!Number.isInteger(value.color_temp_kelvin) || value.color_temp_kelvin < 1000 || value.color_temp_kelvin > 40000) return [];
          data.color_temp_kelvin = value.color_temp_kelvin;
        }
        clean[id] = data;
      }
      return [{name:preset.name.trim(),states:clean}];
    });
  }

  _groupPresetMatches(preset) {
    const ids = Object.keys(preset.states);
    const safe=new Set(this._safeSelectionOperands([...this._selectedLights]));
    return ids.length === safe.size && ids.every(id => safe.has(id));
  }

  _groupPresetAvailable(preset) {
    return Object.entries(preset.states).every(([id, state]) => {
      if (!this._isEntityAvailable(id)) return false;
      if (state.state === 'off') return true;
      if ('brightness' in state && !this._getServiceTargets([id], 'brightness').length) return false;
      if ('rgb_color' in state && !this._getServiceTargets([id], 'rgb').length) return false;
      if ('color_temp_kelvin' in state) {
        if (!this._getServiceTargets([id], 'color_temp').length) return false;
        const a = this._hass.states[id].attributes || {};
        if (Number.isFinite(a.min_color_temp_kelvin) && state.color_temp_kelvin < a.min_color_temp_kelvin) return false;
        if (Number.isFinite(a.max_color_temp_kelvin) && state.color_temp_kelvin > a.max_color_temp_kelvin) return false;
      }
      return true;
    });
  }


  static normalizeScenePreviews(raw) {
    const out={};
    if(!raw||typeof raw!=='object'||Array.isArray(raw))return out;
    for(const [id,colors] of Object.entries(raw).slice(0,500)){
      if(!/^scene\.[a-z0-9_]+$/.test(id)||!Array.isArray(colors))continue;
      const valid=colors.slice(0,12).filter(c=>typeof c==='string'&&/^#[0-9a-f]{6}$/i.test(c)).map(c=>c.toLowerCase());
      if(valid.length)out[id]=valid;
    }
    return out;
  }

  _normalizeSceneMembers(raw) {
    const clean = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return clean;
    for (const [id, members] of Object.entries(raw)) {
      if (/^scene\.[a-z0-9_]+$/.test(id) && Array.isArray(members) && members.length &&
          members.every(m => typeof m === 'string' && /^light\.[a-z0-9_]+$/.test(m))) {
        clean[id] = [...new Set(members)];
      }
    }
    return clean;
  }

  // Return null for a single light, an array for a known group (possibly
  // empty if its membership cannot be verified). Never use names for matching.
  _knownLightGroupMembers(id) {
    const a = this._hass?.states?.[id]?.attributes || {};
    if (Array.isArray(a.entity_id)) {
      if (a.is_hue_group && Array.isArray(a.lights) && a.lights.length !== a.entity_id.length) return [];
      return a.entity_id;
    }
    const mqttMembers = this._zigbeeGroups?.get(id);
    if (mqttMembers instanceof Set) return [...mqttMembers];
    if (a.is_hue_group || this._hass?.entities?.[id]?.platform === 'group') return [];
    return null;
  }

  _expandLightMembers(ids) {
    const result = new Set();
    const visiting = new Set();
    const visit = id => {
      if (typeof id !== 'string' || !/^light\.[a-z0-9_]+$/.test(id) ||
          !this._hass?.states?.[id] || visiting.has(id)) return false;
      const members = this._knownLightGroupMembers(id);
      if (members === null) { result.add(id); return true; }
      if (!members.length) return false;
      visiting.add(id);
      const ok = members.every(visit);
      visiting.delete(id);
      return ok;
    };
    return Array.isArray(ids) && ids.length && ids.every(visit) ? result : null;
  }

  _selectedSceneLightMembers() {
    // Use real selected lights, not the fallback default entity.
    return this._expandLightMembers(this._getControlledEntities().filter(id => id.startsWith('light.')));
  }

  _resolveSceneMembers(id, hueGroups) {
    const a = this._hass?.states?.[id]?.attributes || {};
    // Native HA scenes publish entity_id, including any non-light entities.
    // An explicit mapping cannot override those authoritative members.
    // A member that no longer exists cannot be changed by the scene; it must
    // not hide the scene.
    if ('entity_id' in a) return this._expandLightMembers(this._existingSceneMembers(a.entity_id));
    const reg = this._hass?.entities?.[id];
    if (reg?.platform === 'hue' && reg.device_id) {
      const candidates = hueGroups.get(reg.device_id) || [];
      if (candidates.length === 1) {
        const members = this._expandLightMembers([candidates[0]]);
        if (members) return members;
      }
    }
    return this._expandLightMembers(this._config.scene_members?.[id]);
  }

  _existingSceneMembers(ids) {
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string' && this._hass?.states?.[id]) : ids;
  }

  /**
   * The lights a scene is known to change, for the list shown with nothing
   * selected. Unlike `_resolveSceneMembers` this does not give up on a scene
   * that also contains other devices or a group whose members are unknown:
   * that list answers "which scenes involve this plan", not "which scenes
   * change only the selection".
   */
  _sceneLights(id) {
    const ids = this._hass?.states?.[id]?.attributes?.entity_id;
    const lights = new Set();
    if (!Array.isArray(ids)) return lights;
    for (const member of this._existingSceneMembers(ids)) {
      if (!/^light\.[a-z0-9_]+$/.test(member)) continue;
      const leaves = this._expandLightMembers([member]);
      if (leaves) leaves.forEach(leaf => lights.add(leaf)); else lights.add(member);
    }
    return lights;
  }

  /** Every light this card shows or controls, with the members of its groups. */
  _cardLights(catalog) {
    const cached = this._cardLightsCache;
    if (cached && cached.config === this._config && cached.catalog === catalog) return cached.lights;
    const lights = new Set();
    for (const id of [...(this._config.entities || []), this._config.default_entity]) {
      if (typeof id !== 'string' || !id.startsWith('light.')) continue;
      lights.add(id);
      const leaves = this._expandLightMembers([id]);
      if (leaves) leaves.forEach(leaf => lights.add(leaf));
    }
    this._cardLightsCache = { config: this._config, catalog, lights };
    return lights;
  }

  _sceneMembershipCatalog(force=false) {
    const states=this._hass?.states||{},registry=this._hass?.entities,manual=this._config.scene_members;
    const old=this._sceneCatalog;
    if(!force&&old?.states===states&&old.registry===registry&&old.zigbee===this._zigbeeGroups&&old.manual===manual)return old;
    const hueGroups=new Map(),sceneIds=[],parts=[];
    // HA state references change on every brightness report. Only topology
    // and scene metadata determine matching; ignore other light attributes.
    for(const id in states){
      const a=states[id]?.attributes||{},reg=registry?.[id];
      if(id.startsWith('scene.')){
        sceneIds.push(id);parts.push([id,a.entity_id,a.id,a.name,a.friendly_name,states[id].state==='unavailable',reg?.platform,reg?.device_id]);
      }else if(id.startsWith('light.')){
        const members=this._knownLightGroupMembers(id);
        parts.push([id,members,!!a.is_hue_group,a.is_hue_group?reg?.device_id:null,a.is_hue_group?reg?.platform:null]);
        if(a.is_hue_group&&reg?.platform==='hue'&&reg.device_id){
          if(!hueGroups.has(reg.device_id))hueGroups.set(reg.device_id,[]);
          hueGroups.get(reg.device_id).push(id);
        }
      }
    }
    const signature=JSON.stringify([parts,manual]);
    if(!force&&old?.signature===signature){
      old.states=states;old.registry=registry;old.zigbee=this._zigbeeGroups;old.manual=manual;return old;
    }
    const scenes=[];
    for(const id of sceneIds){
      // `members` is the strict set used to match a selection (null when the
      // scene also changes something else); `lights` is every light it is
      // known to change.
      const st=states[id],strict=this._resolveSceneMembers(id,hueGroups),members=strict?.size?strict:null;
      const lights=members||this._sceneLights(id);
      if(!lights.size)continue;
      const a=st.attributes||{};
      scenes.push({id,name:a.name||a.friendly_name||id,count:lights.size,available:st.state!=='unavailable',members,lights});
    }
    const catalog={states,registry,zigbee:this._zigbeeGroups,manual,signature,scenes,selectionKey:null,matches:null};
    if(!force)this._sceneCatalog=catalog;
    return catalog;
  }

  _getMatchingScenes(force=false) {
    if (!this._config.show_matching_scenes) return [];
    if (!this._selectedLights.size) {
      if (!this._config.always_show_scenes) return [];
      // Nothing selected: every scene that involves this card's lights, by name.
      const catalog=this._sceneMembershipCatalog(force),card=this._cardLights(catalog);
      if(!force&&catalog.selectionKey===''&&catalog.card===card)return catalog.matches;
      const all=catalog.scenes.filter(m=>[...m.lights].some(id=>card.has(id))).map(m=>({...m,selectedCount:0,exact:true}));
      all.sort((a,b)=>String(a.name).localeCompare(String(b.name),undefined,{numeric:true,sensitivity:'base'})||a.id.localeCompare(b.id));
      if(!force){catalog.selectionKey='';catalog.card=card;catalog.matches=all;}
      return all;
    }
    const selected=this._selectedSceneLightMembers();
    if(!selected?.size)return [];
    const catalog=this._sceneMembershipCatalog(force),selectionKey=JSON.stringify([...selected].sort());
    if(!force&&catalog.selectionKey===selectionKey)return catalog.matches;
    const matches=catalog.scenes.filter(m=>m.members&&[...m.members].every(id=>selected.has(id))).map(m=>({...m,selectedCount:selected.size,exact:m.count===selected.size}));
    matches.sort((a,b)=>Number(b.exact)-Number(a.exact)||b.count-a.count||String(a.name).localeCompare(String(b.name))||a.id.localeCompare(b.id));
    if(!force){catalog.selectionKey=selectionKey;catalog.matches=matches;}
    return matches;
  }

  // Previews describe stored states, never the current lights or a guessed
  // palette based on a scene's name. Native colors are approximate swatches.
  _sceneStateSwatch(raw) {
    const v=typeof raw==='string'||typeof raw==='boolean'?{state:raw}:raw;
    if(!v||typeof v!=='object')return {kind:'unknown'};
    if(v.state==='off'||v.state===false)return {kind:'off'};
    if(v.state!=='on'&&v.state!==true)return {kind:'unknown'};
    const valid=(a,n,max=255)=>Array.isArray(a)&&a.length===n&&a.every(x=>Number.isFinite(x)&&x>=0&&x<=max);
    const clamp=x=>Math.max(0,Math.min(255,Math.round(x)));
    let rgb=null;
    const kelvin=Number(v.color_temp_kelvin??v.kelvin??(v.color_temp>0?1000000/v.color_temp:NaN));
    if(v.color_mode==='color_temp'&&kelvin>0)rgb=this._kelvinToRgb(kelvin);
    else if(valid(v.rgb_color,3))rgb=v.rgb_color;
    else if(valid(v.rgbw_color,4)||valid(v.rgbww_color,5)){
      const a=v.rgbw_color||v.rgbww_color;
      const white=a.length===4?a[3]:Math.max(a[3],a[4]);
      const w=a.length===4?[255,255,255]:this._kelvinToRgb(2700+3800*(a[4]/Math.max(1,a[3]+a[4])));
      rgb=a.slice(0,3).map((c,i)=>clamp(c+white*w[i]/255));
    }else if(valid(v.hs_color,2,360)&&v.hs_color[1]<=100){
      const [h,s]=v.hs_color, sat=s/100,c=sat,x=c*(1-Math.abs((h/60)%2-1)),m=1-c;
      rgb=([[c,x,0],[x,c,0],[0,c,x],[0,x,c],[x,0,c],[c,0,x]][Math.floor(h/60)%6]).map(a=>clamp((a+m)*255));
    }else if(valid(v.xy_color,2,1)&&v.xy_color[1]>.0001){
      const [x,y]=v.xy_color,X=x/y,Z=(1-x-y)/y;
      let c=[1.656492*X-.354851-.255038*Z,-.707196*X+1.655397+.036152*Z,.051713*X-.121364+1.011530*Z].map(v=>Math.max(0,v));
      const max=Math.max(1,...c);rgb=c.map(v=>{v/=max;return clamp(255*(v<=.0031308?12.92*v:1.055*Math.pow(v,1/2.4)-.055));});
    }else if(kelvin>0)rgb=this._kelvinToRgb(kelvin);
    if(!rgb)return {kind:'unknown'};
    const brightness=Number.isFinite(v.brightness)?Math.max(0,Math.min(1,v.brightness/255)):1;
    if(brightness===0)return {kind:'off'};
    // Preview brightness without making dim saturated colors illegible.
    const scale=.30+.70*Math.sqrt(brightness);
    return {kind:'color',rgb:rgb.map(c=>clamp(c*scale))};
  }

  _scenePalette(entities) {
    if(!entities||typeof entities!=='object'||Array.isArray(entities))return [];
    const bins=new Map();
    for(const [id,state] of Object.entries(entities)){
      if(!id.startsWith('light.'))continue;
      const swatch=this._sceneStateSwatch(state);
      const key=swatch.kind==='color'?'c:'+swatch.rgb.map(c=>Math.round(c/24)).join(','):swatch.kind;
      const entry=bins.get(key);
      if(entry)entry.count++;else bins.set(key,{...swatch,count:1});
    }
    const color=[...bins.values()].filter(s=>s.kind==='color').sort((a,b)=>b.count-a.count);
    // Preserve off/unknown markers even in a very diverse scene.
    const result=color.slice(0,Math.max(1,8-(bins.has('off')?1:0)-(bins.has('unknown')?1:0)));
    if(color.length>result.length)for(const omitted of color.slice(result.length)){
      let best=result[0],d=Infinity;
      for(const c of result){const q=c.rgb.reduce((n,v,i)=>n+(v-omitted.rgb[i])**2,0);if(q<d){best=c;d=q;}}
      best.count+=omitted.count;
    }
    const hue=rgb=>Math.atan2(Math.sqrt(3)*(rgb[1]-rgb[2]),2*rgb[0]-rgb[1]-rgb[2]);
    result.sort((a,b)=>hue(a.rgb)-hue(b.rgb));
    for(const key of ['unknown','off'])if(bins.has(key))result.push(bins.get(key));
    return result;
  }

  _scenePaletteHtml(palette,source='') {
    const esc=v=>this._escapeHtml(v);
    if(!palette?.length)return '<span class="scene-swatch scene-swatch-unavailable" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3.5" y="4" width="17" height="16" rx="4"/><circle cx="9" cy="9" r="1.5"/><path d="m4 16 5-4 4 3 3-4 4 5" stroke-linejoin="round" opacity=".7"/></svg><span>No preview</span></span>';
    const allOff=palette.every(p=>p.kind==='off');
    return '<span class="scene-swatch" data-palette-source="'+esc(source)+'" aria-hidden="true">'+palette.map(p=>{
      const style='flex:'+Math.max(1,Math.min(10000,Number(p.count)||1))+' 1 0;'+(p.kind==='color'?'background:rgb('+p.rgb.map(v=>Math.max(0,Math.min(255,Math.round(v)))).join(',')+');':'');
      return '<i class="scene-band '+(p.kind==='off'?'scene-band-off':p.kind==='unknown'?'scene-band-unknown':'')+'" style="'+style+'"></i>';
    }).join('')+(allOff?'<span class="scene-off-label">All off</span>':'')+'</span>';
  }

  _scenePreviewScope() {
    return String(this._hass?.user?.id||'')+'|'+String(this._hass?.user?.is_admin===true);
  }

  _scenePreviewId(id) {
    const v=this._hass?.states?.[id]?.attributes?.id;
    // HA exposes its editable scene's unique config ID separately from
    // the scene entity ID. Never construct IDs from names or entity slugs.
    return (typeof v==='string'||typeof v==='number')&&String(v).length>0&&String(v).length<=256?String(v):null;
  }

  _scenePreview(id) {
    const custom=this._config.scene_previews?.[id];
    if(custom?.length)return {palette:custom.map(c=>({kind:'color',rgb:[1,3,5].map(i=>parseInt(c.slice(i,i+2),16)),count:1})),source:'Custom preview'};
    const configId=this._scenePreviewId(id);
    if(!configId||this._hass?.user?.is_admin!==true||this._scenePreviewCacheScope!==this._scenePreviewScope())return null;
    const entry=this._scenePreviewCache?.get(configId);
    return entry?.palette?.length?{palette:entry.palette,source:'Stored scene colors'}:null;
  }

  _scheduleScenePreviews() {
    if(this._scenePreviewRaf!=null||typeof requestAnimationFrame!=='function'||!this.isConnected)return;
    this._scenePreviewRaf=requestAnimationFrame(()=>{this._scenePreviewRaf=null;this._loadVisibleScenePreviews();});
  }

  _loadVisibleScenePreviews() {
    if(this._hass?.user?.is_admin!==true||typeof this._hass.callApi!=='function'||!this.isConnected)return;
    const scope=this._scenePreviewScope();
    if(this._scenePreviewCacheScope!==scope){
      this._scenePreviewCacheScope=scope;this._scenePreviewCache=new Map();
      this._scenePreviewInFlight=new Set();
    }
    const cache=this._scenePreviewCache,inFlight=this._scenePreviewInFlight,rail=this.shadowRoot?.querySelector('.scene-rail');
    if(!rail||!rail.clientWidth)return;
    const rect=rail.getBoundingClientRect(),now=Date.now();this._scenePreviewLastScan=now;
    for(const tile of rail.querySelectorAll('[data-matching-scene]')){
      if(inFlight.size>=3)break;
      const b=tile.getBoundingClientRect();
      if(b.right<rect.left-150||b.left>rect.right+160)continue;
      const id=tile.dataset.matchingScene,configId=this._scenePreviewId(id);
      if(!configId||this._config.scene_previews?.[id]?.length||inFlight.has(configId)||(cache.get(configId)?.expires||0)>now)continue;
      inFlight.add(configId);
      const hass=this._hass;
      // GET only, no scene activation or external traffic to guess palettes.
      Promise.resolve().then(()=>hass.callApi('GET','config/scene/config/'+encodeURIComponent(configId))).then(raw=>{
        const palette=this._scenePalette(raw?.entities);
        cache.set(configId,{palette,expires:Date.now()+5*60*1000});
      },()=>cache.set(configId,{palette:[],expires:Date.now()+10*60*1000})).catch(()=>cache.set(configId,{palette:[],expires:Date.now()+10*60*1000})).finally(()=>{
        inFlight.delete(configId);
        while(cache.size>160)cache.delete(cache.keys().next().value);
        if(this.isConnected&&this._scenePreviewCache===cache&&this._scenePreviewScope()===scope){this._refreshGroupPresets();this._scheduleScenePreviews();}
      });
    }
  }

  _rememberSavedScenePreview(configId,entities) {
    if(this._scenePreviewCacheScope!==this._scenePreviewScope()){
      this._scenePreviewCacheScope=this._scenePreviewScope();this._scenePreviewCache=new Map();this._scenePreviewInFlight=new Set();
    }
    this._scenePreviewCache.set(String(configId),{palette:this._scenePalette(entities),expires:Date.now()+5*60*1000});
    while(this._scenePreviewCache.size>160)this._scenePreviewCache.delete(this._scenePreviewCache.keys().next().value);
  }

  _sceneTile({key,attrs,name,detail,available,preview,saved=false}) {
    const esc=v=>this._escapeHtml(v),feedback=this._sceneFeedback?.get(key),busy=feedback==='busy',done=feedback==='done';
    const palette=preview?.palette||[],source=preview?.source||'Color preview unavailable';
    const title=name+' · '+detail+(saved?' · Saved from this card':'')+' · '+source+(available?'':' · Unavailable');
    return '<button type="button" class="scene-tile" data-scene-key="'+esc(key)+'" '+attrs+' '+(!available?'disabled ':'')+(busy?'aria-busy="true" aria-disabled="true" ':'')+'title="'+esc(title)+'" aria-label="'+esc(title)+'">'+
      '<span class="scene-tile-art">'+this._scenePaletteHtml(palette,source)+(saved?'<span class="scene-saved-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M17 3H7a2 2 0 0 0-2 2v16l7-3 7 3V5a2 2 0 0 0-2-2z"/></svg></span>':'')+(busy?'<span class="scene-feedback scene-spinner" aria-hidden="true"></span>':done?'<span class="scene-feedback" aria-hidden="true">✓</span>':'')+'</span>'+
      '<span class="scene-tile-name">'+esc(name)+'</span><span class="scene-tile-detail">'+esc(detail)+'</span></button>';
  }

  /** ---------- Label for scenes saved from the card ---------- */

  /**
   * Scenes saved from the card carry a Home Assistant label (`scene_label`),
   * so they can be told apart and filtered in Settings → Scenes, and the card
   * marks them in its strip. The label id is looked up by name once.
   */
  _sceneLabelId() {
    const name=this._config.scene_label;
    if(!name||typeof this._hass?.callWS!=='function')return null;
    const cache=this._sceneLabelLookup;
    if(cache&&cache.name===name)return cache.id;
    const lookup=this._sceneLabelLookup={name,id:null,promise:null};
    lookup.promise=Promise.resolve().then(()=>this._hass.callWS({type:'config/label_registry/list'})).then(list=>{
      const hit=(Array.isArray(list)?list:[]).find(l=>String(l?.name||'').toLowerCase()===name.toLowerCase());
      lookup.id=hit?.label_id||null;
      if(lookup.id&&this._sceneLabelLookup===lookup&&this.isConnected)this._refreshGroupPresets();
      return lookup.id;
    }).catch(()=>null);
    return null;
  }

  _isCardSavedScene(id) {
    const labels=this._hass?.entities?.[id]?.labels;
    if(!Array.isArray(labels)||!labels.length)return false;
    const labelId=this._sceneLabelId();
    return !!labelId&&labels.includes(labelId);
  }

  /**
   * After a save: once the new scene's entity exists (found by the config id
   * it was saved under, never by name), put the label on it. Labels are
   * optional: a failure leaves the scene saved and is only logged.
   */
  _labelSavedScenes() {
    const pending=this._pendingSceneLabels;
    if(!pending?.size||!this._config.scene_label||typeof this._hass?.callWS!=='function')return;
    const states=this._hass.states||{},now=Date.now();
    for(const [configId,since] of [...pending]){
      const entityId=Object.keys(states).find(id=>id.startsWith('scene.')&&String(states[id]?.attributes?.id)===configId);
      if(!entityId){if(now-since>60000)pending.delete(configId);continue;}
      pending.delete(configId);
      const hass=this._hass,name=this._config.scene_label;
      this._sceneLabelId();
      Promise.resolve(this._sceneLabelLookup.promise).then(async found=>{
        let labelId=found;
        if(!labelId){
          labelId=(await hass.callWS({type:'config/label_registry/create',name,icon:'mdi:floor-plan'}))?.label_id;
          if(this._sceneLabelLookup?.name===name)this._sceneLabelLookup.id=labelId||null;
        }
        if(!labelId)return;
        const existing=hass.entities?.[entityId]?.labels||[];
        await hass.callWS({type:'config/entity_registry/update',entity_id:entityId,labels:[...new Set([...existing,labelId])]});
        if(this.isConnected)this._refreshGroupPresets();
      }).catch(err=>console.warn('[spatial-light-card] could not label the saved scene:',err));
    }
  }

  /** The card entities a scene or combination tile changes: its lights, and any group on the plan whose members it covers. */
  _sceneTileEntities(tile) {
    let lights=null;
    if(tile.dataset.matchingScene)lights=this._getMatchingScenes().find(m=>m.id===tile.dataset.matchingScene)?.lights;
    else if(tile.dataset.groupPreset!==undefined)lights=new Set(Object.keys(this._config.group_presets?.[Number(tile.dataset.groupPreset)]?.states||{}));
    if(!lights?.size)return null;
    const ids=[...lights];
    for(const id of this._config.entities||[]){
      if(lights.has(id)||!id.startsWith('light.'))continue;
      const members=this._expandLightMembers([id]);
      if(members?.size&&[...members].every(m=>lights.has(m)))ids.push(id);
    }
    return ids;
  }

  _renderMatchingSceneContent() {
    return this._getMatchingScenes().map(m=>this._sceneTile({key:'scene:'+m.id,attrs:'data-matching-scene="'+this._escapeHtml(m.id)+'"',name:m.name,
      detail:(m.exact?(m.count===1?'1 light':m.count+' lights'):m.count+' of '+m.selectedCount+' lights')+(this._isCardSavedScene(m.id)?' · from this card':''),available:m.available,preview:this._scenePreview(m.id),saved:this._isCardSavedScene(m.id)})).join('');
  }

  async _applySceneTile(key,apply) {
    this._sceneFeedback ||= new Map();
    if(this._sceneFeedback.get(key)==='busy')return false;
    this._sceneFeedback.set(key,'busy');this._refreshGroupPresets();
    let ok=false;
    try{ok=await apply();return ok;}
    finally{
      if(ok){
        this._sceneFeedback.set(key,'done');
        setTimeout(()=>{if(this._sceneFeedback?.get(key)==='done'){this._sceneFeedback.delete(key);if(this.isConnected)this._refreshGroupPresets();}},1600);
      }else this._sceneFeedback.delete(key);
      if(this.isConnected)this._refreshGroupPresets();
    }
  }

  async _activateMatchingScene(id) {
    // Revalidate against current membership and selection, never trust stale DOM.
    const scene = this._getMatchingScenes(true).find(m => m.id === id && m.available);
    if (!scene) return false;
    try {
      const lights=[...(scene.lights||scene.members||[])];
      this._captureUndo('scene', lights);
      await this._svc('scene','turn_on',{entity_id:id});
      this._announceApplied(scene.name,lights);
      return true;
    } catch (err) {
      this._announce('Scene activation failed: '+scene.name);
      console.warn('[spatial-light-card] scene activation failed',err);
      return false;
    }
  }

  _getShuffleSlots() {
    if (!this._config.shuffle_colors) return [];
    const slots = [];
    const ids=new Set();
    for(const root of this._getControlledEntities()){
      if(!root.startsWith('light.'))continue;
      const leaves=this._expandLightMembers([root]);
      if(leaves)for(const id of leaves)ids.add(id);
    }
    for (const id of ids) {
      const st = this._hass?.states?.[id];
      if (st?.state !== 'on') continue;
      const a = st.attributes || {};
      if (a.dynamics || (a.effect && !['none','off'].includes(String(a.effect).toLowerCase()))) continue;
      const modes = a.supported_color_modes;
      if (!Array.isArray(modes) || !modes.length) continue;
      const slot = {id, brightness: Number.isInteger(a.brightness) && a.brightness >= 1 && a.brightness <= 255 ? a.brightness : null,
        rgb: modes.some(m => SpatialLightColorCard.RGB_COLOR_MODES.has(m)), temp: modes.includes('color_temp'),
        min: Number.isFinite(a.min_color_temp_kelvin) ? a.min_color_temp_kelvin : 1000,
        max: Number.isFinite(a.max_color_temp_kelvin) ? a.max_color_temp_kelvin : 40000};
      if (a.color_mode === 'color_temp' && slot.temp && Number.isInteger(a.color_temp_kelvin) &&
          a.color_temp_kelvin >= slot.min && a.color_temp_kelvin <= slot.max) {
        slot.color = {color_temp_kelvin:a.color_temp_kelvin};
      } else if (SpatialLightColorCard.RGB_COLOR_MODES.has(a.color_mode) && slot.rgb &&
          Array.isArray(a.rgb_color) && a.rgb_color.length === 3 &&
          a.rgb_color.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
        slot.color = {rgb_color:[...a.rgb_color]};
      } else continue;
      slots.push(slot);
    }
    return slots;
  }

  _shuffleColorFits(slot, color) {
    if ('rgb_color' in color) return slot.rgb;
    return slot.temp && color.color_temp_kelvin >= slot.min && color.color_temp_kelvin <= slot.max;
  }

  _canSwapColors(a,b,ca=a.color,cb=b.color) {
    return JSON.stringify(ca) !== JSON.stringify(cb) &&
      this._shuffleColorFits(a,cb) && this._shuffleColorFits(b,ca);
  }

  _canShuffleSelectedColors(slots = this._getShuffleSlots()) {
    return slots.some((a,i) => slots.slice(i+1).some(b => this._canSwapColors(a,b)));
  }

  _makeColorShufflePlan(slots, random=Math.random) {
    // Random compatible swaps conserve the multiset of colors. Keep power and
    // brightness attached to the fixture, not the shuffled color. Avoid a no-op.
    const colors = slots.map(s => s.color);
    const keys = colors.map(c => JSON.stringify(c));
    for (let i=slots.length-1;i>0;i--) {
      const compatible = [];
      for (let j=0;j<i;j++) if (this._canSwapColors(slots[i],slots[j],colors[i],colors[j])) compatible.push(j);
      if (compatible.length) {
        const j = compatible[Math.floor(random()*compatible.length)];
        [colors[i],colors[j]] = [colors[j],colors[i]];
      }
    }
    if (colors.every((c,i) => JSON.stringify(c) === keys[i])) {
      outer: for (let i=0;i<slots.length;i++) for (let j=i+1;j<slots.length;j++) {
        if (this._canSwapColors(slots[i],slots[j],colors[i],colors[j])) {
          [colors[i],colors[j]] = [colors[j],colors[i]];
          break outer;
        }
      }
    }
    return slots.flatMap((s,i) => {
      if (JSON.stringify(colors[i]) === keys[i]) return [];
      return [{id:s.id, data:{...colors[i], ...(s.brightness === null ? {} : {brightness:s.brightness})}}];
    });
  }

  static get COLOR_PALETTES() {
    return [
      {id:'golden-hour',name:'Golden hour',colors:['#ffb05e','#ffd6a0','#f0804f','#ffe1b5','#dc754e']},
      {id:'rose-dusk',name:'Rose dusk',colors:['#e991af','#db688a','#fab99d','#b27bd5','#f6ced8']},
      {id:'ocean',name:'Ocean',colors:['#4ba5ea','#36b6d5','#6bd9dc','#748fe7','#a3e3e4']},
      {id:'aurora',name:'Aurora',colors:['#45d6b5','#9b82ed','#70b9ed','#77d6a1','#bf9bea']},
      {id:'candlelight',name:'Candlelight',colors:['#ffb16b','#ffc989','#ffe0a7','#f4ab5b','#ffe9ca']},
      {id:'lavender',name:'Lavender sky',colors:['#ad95eb','#e4b6ed','#8a94e4','#c0a4f1','#efc8cb']},
      {id:'forest',name:'Forest',colors:['#89c99a','#b0d3a1','#5bb3a2','#d7dbac','#64af7a']},
      {id:'blue-hour',name:'Blue hour',colors:['#7898ee','#7185d5','#9eb9f3','#9b91e3','#b9c9ec']}
    ];
  }

  _makePalettePlan(slots,colors,random=Math.random) {
    const eligible=slots.filter(s=>s.rgb),palette=[...new Set(colors.filter(c=>/^#[0-9a-f]{6}$/i.test(c)).map(c=>c.toLowerCase()))].map(c=>[1,3,5].map(i=>parseInt(c.slice(i,i+2),16)));
    if(!eligible.length||!palette.length)return [];
    // Balanced sampling, not independent random picks: every full cycle
    // uses each color once. Randomize the order for the physical fixtures.
    const assigned=[];
    while(assigned.length<eligible.length){
      const bag=palette.slice();
      for(let i=bag.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[bag[i],bag[j]]=[bag[j],bag[i]];}
      assigned.push(...bag);
    }
    assigned.length=eligible.length;
    const same=(s,rgb)=>JSON.stringify(s.color?.rgb_color)===JSON.stringify(rgb);
    if(eligible.every((s,i)=>same(s,assigned[i]))&&palette.length>1){
      if(eligible.length===1)assigned[0]=palette.find(rgb=>!same(eligible[0],rgb))||assigned[0];
      else outer:for(let i=0;i<assigned.length;i++)for(let j=i+1;j<assigned.length;j++)if(JSON.stringify(assigned[i])!==JSON.stringify(assigned[j])){
        [assigned[i],assigned[j]]=[assigned[j],assigned[i]];break outer;
      }
    }
    return eligible.flatMap((s,i)=>same(s,assigned[i])?[]:[{id:s.id,data:{rgb_color:assigned[i],...(s.brightness===null?{}:{brightness:s.brightness})}}]);
  }

  _renderShuffleContent() {
    if(!this._config.shuffle_colors||!this._selectedLights.size)return '';
    const slots=this._getShuffleSlots(),canShuffle=this._canShuffleSelectedColors(slots),canPalette=slots.filter(s=>s.rgb).length>=2;
    if(slots.length<2)return '';
    const shuffleTitle=canShuffle?'Redistribute existing colors among selected lights without changing power or brightness':'Select at least two lit lights with different compatible colors';
    const shuffle='<button type="button" class="scene-tool shuffle-color-button" data-shuffle-colors '+(this._colorShuffleBusy||!canShuffle?'disabled ':'')+'title="'+shuffleTitle+'"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7h3c5 0 7 10 12 10h3M17 13l4 4-4 4M3 17h3c2 0 3-2 4-4M14 9c1-1 2-2 4-2h3M17 3l4 4-4 4"/></svg><span>Shuffle</span></button>';
    const palettes=canPalette?'<button type="button" class="scene-tool" data-open-palettes '+(this._colorShuffleBusy?'disabled ':'')+'title="Apply a coordinated color palette to selected, lit color lights"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="4"/><circle cx="16" cy="8" r="4"/><circle cx="12" cy="15" r="4"/></svg><span>Palettes</span></button>':'';
    return shuffle+palettes;
  }

  async _applyColorPlan(plan,kind,label) {
    if(this._colorShuffleBusy||!plan.length)return false;
    this._colorShuffleBusy=true;this._refreshGroupPresets();
    try{
      this._captureUndo(kind,plan.map(p=>p.id));
      // Combine identical payloads, but never send group commands with
      // a palette assignment: each explicitly verified leaf is targeted.
      const batches=new Map();
      for(const {id,data} of plan){
        const key=JSON.stringify(data);if(!batches.has(key))batches.set(key,{data,ids:[]});batches.get(key).ids.push(id);
      }
      const results=await Promise.allSettled([...batches.values()].map(async ({data,ids})=>this._svc('light','turn_on',{entity_id:ids.length===1?ids[0]:ids,...data})));
      if(results.some(r=>r.status==='rejected')){
        const message=label+' could not be fully applied.';
        this._announce(message);
        if(typeof this.dispatchEvent==='function')this.dispatchEvent(new CustomEvent('hass-notification',{detail:{message},bubbles:true,composed:true}));
        return false;
      }
      this._announceApplied(label,plan.map(p=>p.id));return true;
    }finally{this._colorShuffleBusy=false;this._refreshGroupPresets();}
  }

  async _shuffleSelectedColors() {
    if(this._colorShuffleBusy)return false;
    return this._applyColorPlan(this._makeColorShufflePlan(this._getShuffleSlots()),'shuffle','Shuffled colors');
  }

  _openColorPalettes() {
    if(this.shadowRoot?.querySelector('.scene-modal[open]')||this._colorShuffleBusy||!this._config.shuffle_colors||!this._selectedLights.size)return;
    const slots=this._getShuffleSlots().filter(s=>s.rgb);
    if(slots.length<2)return;
    const selection=JSON.stringify([...this._selectedLights].sort());
    const palettes=SpatialLightColorCard.COLOR_PALETTES;
    const dialog=document.createElement('dialog');dialog.className='scene-modal palette-modal';dialog.setAttribute('aria-labelledby','scenePaletteTitle');
    dialog.innerHTML='<div class="scene-modal-form"><div class="scene-modal-heading"><h3 id="scenePaletteTitle">Color palettes</h3><button type="button" class="scene-modal-close" aria-label="Close">×</button></div>'+
      '<p>Give <strong>'+slots.length+' lit color lights</strong> a coordinated look. Brightness and off lights stay unchanged. Tap a palette to apply it, then use Shuffle to rearrange its colors.</p>'+
      '<div class="palette-gallery">'+palettes.map(p=>{
        const palette=p.colors.map(c=>({kind:'color',count:1,rgb:[1,3,5].map(i=>parseInt(c.slice(i,i+2),16))}));
        return '<button type="button" class="scene-tile palette-tile" data-color-palette="'+p.id+'">'+this._scenePaletteHtml(palette,'Color palette')+'<span class="scene-tile-name">'+this._escapeHtml(p.name)+'</span></button>';
      }).join('')+'</div></div>';
    this.shadowRoot.append(dialog);
    dialog.querySelector('.scene-modal-close').onclick=()=>dialog.close();
    dialog.addEventListener('keydown',e=>e.stopPropagation());
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    dialog.querySelectorAll('[data-color-palette]').forEach(b=>b.onclick=()=>{
      const palette=palettes.find(p=>p.id===b.dataset.colorPalette);
      dialog.close();
      if(!palette||selection!==JSON.stringify([...this._selectedLights].sort()))return;
      const eligible=this._getShuffleSlots().filter(s=>s.rgb);
      if(eligible.length<2)return;
      this._applyColorPlan(this._makePalettePlan(eligible,palette.colors),'palette',palette.name);
    });
    try{dialog.showModal();}catch(_){dialog.remove();}
  }


  _normalizeSelectionScripts(raw) {
    if(!Array.isArray(raw))return [];
    return raw.slice(0,40).flatMap(v=>{
      const p=typeof v==='string'?{script:v}:v;
      if(!p||typeof p!=='object'||!/^script\.[a-z0-9_]+$/.test(p.script||''))return [];
      return [{script:p.script,name:typeof p.name==='string'?p.name.slice(0,100):'',data:p.data&&typeof p.data==='object'&&!Array.isArray(p.data)?JSON.parse(JSON.stringify(p.data)):{}}];
    });
  }

  _renderSelectionActions() {
    const scripts=this._config.script_buttons||[];
    if(!this._selectedLights.size)return {buttons:'',save:''};
    const targets=this._getControlledEntities().filter(id=>this._isEntityAvailable(id));
    const buttons=scripts.map((p,i)=>{
      const label=this._escapeHtml(p.name||this._hass?.states?.[p.script]?.attributes?.friendly_name||p.script.split('.')[1]);
      return '<button class="group-preset-button" type="button" data-selection-script="'+i+'" '+(targets.length?'':'disabled')+' title="Run script with selected entity IDs">'+label+'</button>';
    }).join('');
    const members=this._selectedSceneLightMembers();
    const canSave=!!(members?.size&&[...members].every(id=>this._isEntityAvailable(id))&&this._hass?.callApi&&!this._savingScene);
    const save=this._config.show_save_scene&&this._hass?.user?.is_admin!==false&&[...this._selectedLights].some(id=>id.startsWith('light.'))
      ?'<button type="button" class="scene-tool scene-tool-save" data-save-light-scene '+(canSave?'':'disabled ')+'title="'+(canSave?'Save current states of '+members.size+' selected lights as a persistent Home Assistant scene':'Every selected light must be available and its membership known')+'"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg><span>Save scene</span></button>':'';
    return {buttons,save};
  }

  async _runSelectionScript(index) {
    const p=this._config.script_buttons?.[index];
    if(!p||!this._selectedLights.size)return false;
    const ids=this._getControlledEntities().filter(id=>this._isEntityAvailable(id));
    if(!ids.length)return false;
    // A script is arbitrary user automation. Do not advertise it as undoable.
    try{await this._hass.callService('script',p.script.split('.')[1],{...p.data,entity_id:ids});return true;}
    catch(err){this._announce('Script failed: '+String(err?.message||err));return false;}
  }

  _captureSceneStates() {
    if(!this._selectedLights.size)return null;
    const ids=this._selectedSceneLightMembers();
    if(!ids?.size||![...ids].every(id=>this._isEntityAvailable(id)))return null;
    const entities={};
    for(const id of ids){
      const snap=this._snapshotEntityState(id);
      if(!snap||!['on','off'].includes(snap.state))return null;
      const {data}=this._restorePayload(id,snap);
      // Scene configuration contains state attributes, not service arguments.
      // Preserve native colour mode; HA reproduces white from brightness.
      const state={state:snap.state,...data};
      if(snap.state==='on'&&snap.color_mode){
        if(snap.color_mode==='white'){delete state.white;if(snap.brightness!=null)state.brightness=snap.brightness;state.color_mode='white';}
        else if(['hs','rgb','xy','rgbw','rgbww','color_temp'].includes(snap.color_mode)){
          const attr={hs:'hs_color',rgb:'rgb_color',xy:'xy_color',rgbw:'rgbw_color',rgbww:'rgbww_color',color_temp:'color_temp_kelvin'}[snap.color_mode];
          if(state[attr]!=null)state.color_mode=snap.color_mode;
          else if(state.rgb_color)state.color_mode='rgb';
        }else if(['brightness','onoff'].includes(snap.color_mode))state.color_mode=snap.color_mode;
      }
      entities[id]=state;
    }
    return entities;
  }

  _closeSceneDialog() {
    const dialog=this.shadowRoot?.querySelector('.scene-modal[open]');
    if(dialog)dialog.close();
  }

  _askSceneName(entities) {
    const count=Object.keys(entities).length;
    if(!this.shadowRoot||typeof document==='undefined'||typeof HTMLDialogElement==='undefined')return Promise.resolve(window.prompt('Save '+count+' lights as a Home Assistant scene:','')?.trim()||null);
    if(this.shadowRoot.querySelector('.scene-modal[open]'))return Promise.resolve(null);
    const dialog=document.createElement('dialog');dialog.className='scene-modal';dialog.setAttribute('aria-labelledby','sceneSaveTitle');
    dialog.innerHTML='<form class="scene-modal-form"><div class="scene-modal-heading"><h3 id="sceneSaveTitle">Save scene</h3><button type="button" class="scene-modal-close" aria-label="Close">×</button></div>'+
      this._scenePaletteHtml(this._scenePalette(entities),'Current captured light states')+
      '<p>Save the current look of <strong>'+count+' selected '+(count===1?'light':'lights')+'</strong>. The scene will change only these lights.</p><label for="sceneName">Scene name</label><input id="sceneName" name="name" type="text" maxlength="120" placeholder="e.g. Movie night" autocomplete="off" required>'+
      '<div class="scene-modal-actions"><button type="button" data-scene-cancel>Cancel</button><button type="submit" data-scene-confirm class="scene-primary" disabled>Save scene</button></div></form>';
    this.shadowRoot.append(dialog);
    const input=dialog.querySelector('#sceneName'),confirm=dialog.querySelector('[data-scene-confirm]');
    return new Promise(resolve=>{
      let name=null;
      input.oninput=()=>confirm.disabled=!input.value.trim();
      dialog.querySelector('form').onsubmit=e=>{e.preventDefault();name=input.value.trim();if(name)dialog.close();};
      dialog.querySelectorAll('.scene-modal-close,[data-scene-cancel]').forEach(b=>b.onclick=()=>dialog.close());
      dialog.addEventListener('keydown',e=>e.stopPropagation());
      dialog.addEventListener('close',()=>{dialog.remove();resolve(name);},{once:true});
      try{dialog.showModal();input.focus();}
      catch(_){dialog.remove();resolve(window.prompt('Save '+count+' lights as a Home Assistant scene:','')?.trim()||null);}
    });
  }

  async _saveSelectionScene() {
    if(this._savingScene||this._config.show_save_scene===false||this._hass?.user?.is_admin===false||this.shadowRoot?.querySelector('.scene-modal[open]'))return false;
    const entities=this._captureSceneStates();
    if(!entities||!this._hass?.callApi){this._announce('Cannot save this selection as a scene');return false;}
    const name=await this._askSceneName(entities);
    if(!name||this._hass?.user?.is_admin===false||this._config.show_save_scene===false)return false;
    // Unique config id, not the entity ID; this is the API used by HA's
    // scene editor. Never overwrite an existing scene implicitly.
    const id=typeof crypto!=='undefined'&&typeof crypto.randomUUID==='function'?crypto.randomUUID().replaceAll('-',''):Date.now().toString(36)+Math.random().toString(36).slice(2);
    this._savingScene=true;
    if(this.shadowRoot)this._refreshGroupPresets();
    try{
      await this._hass.callApi('POST','config/scene/config/'+id,{id,name,entities});
      this._rememberSavedScenePreview(id,entities);
      if(this._config.scene_label){(this._pendingSceneLabels ||= new Map()).set(id,Date.now());this._labelSavedScenes();}
      const message='Saved scene: '+name+' ('+Object.keys(entities).length+' lights)';
      this._announce(message);
      if(typeof this.dispatchEvent==='function')this.dispatchEvent(new CustomEvent('hass-notification',{detail:{message},bubbles:true,composed:true}));
      return true;
    }catch(err){this._announce('Scene not saved: '+String(err?.message||err));const failed='Scene not saved. Home Assistant needs scene editing permission and a scenes.yaml include for scenes saved from the interface.';if(typeof this.dispatchEvent==='function')this.dispatchEvent(new CustomEvent('hass-notification',{detail:{message:failed},bubbles:true,composed:true}));return false;}
    finally{this._savingScene=false;if(this.shadowRoot)this._refreshGroupPresets();}
  }

  _renderGroupPresetContent() {
    return (this._config.group_presets||[]).map((p,i)=>({p,i})).filter(({p})=>this._groupPresetMatches(p)).map(({p,i})=>
      this._sceneTile({key:'preset:'+i,attrs:'data-group-preset="'+i+'"',name:p.name,detail:'Combination · '+Object.keys(p.states).length+' lights',
        available:this._groupPresetAvailable(p),preview:{palette:this._scenePalette(p.states),source:'Saved combination colors'}})).join('');
  }

  _patchSceneButtons(parent,html) {
    if(parent._content===html)return;
    const template=document.createElement('template');template.innerHTML=html;
    const key=el=>el.getAttribute('data-scene-key')||[...el.attributes].filter(a=>/^data-(save-light-scene|shuffle-colors|open-palettes|selection-script)$/.test(a.name)).map(a=>a.name+':'+a.value).join('|');
    const old=new Map([...parent.children].map(el=>[key(el),el]));
    let at=parent.firstElementChild;
    for(const next of [...template.content.children]){
      const k=key(next),prior=old.get(k);
      if(prior){
        old.delete(k);
        for(const a of [...prior.attributes])if(!next.hasAttribute(a.name))prior.removeAttribute(a.name);
        for(const a of next.attributes)if(prior.getAttribute(a.name)!==a.value)prior.setAttribute(a.name,a.value);
        if(prior.innerHTML!==next.innerHTML)prior.innerHTML=next.innerHTML;
        if(prior!==at)parent.insertBefore(prior,at);
        at=prior.nextElementSibling;
      }else{parent.insertBefore(next,at);at=next.nextElementSibling;}
    }
    old.forEach(el=>el.remove());parent._content=html;
  }

  _refreshGroupPresets() {
    const area=this.shadowRoot?.querySelector('.group-preset-area');
    if(!area)return;
    const tiles=this._renderMatchingSceneContent()+this._renderGroupPresetContent();
    const {buttons,save}=this._renderSelectionActions(),tools=this._renderShuffleContent()+save;
    if(!area.querySelector('.scene-strip-header')){
      area.innerHTML='<div class="scene-strip-header"><strong class="scene-strip-title">Scenes</strong><div class="scene-tools"></div></div><div class="scene-rail" role="group" aria-label="Scenes and combinations for selected lights" tabindex="0"></div><div class="scene-scripts" role="group" aria-label="Selection scripts"></div>';
      const rail=area.querySelector('.scene-rail');
      rail.addEventListener('scroll',()=>this._scheduleScenePreviews(),{passive:true});
      // Pointing at a tile shows on the plan which lights it changes.
      rail.addEventListener('pointerover',e=>{if(e.pointerType==='mouse'){const tile=e.target.closest('.scene-tile');this._highlightEntities(tile?this._sceneTileEntities(tile):null);}});
      rail.addEventListener('pointerleave',e=>{if(e.pointerType==='mouse')this._highlightEntities(null);});
    }
    const rail=area.querySelector('.scene-rail'),toolbar=area.querySelector('.scene-tools'),scripts=area.querySelector('.scene-scripts'),header=area.querySelector('.scene-strip-header');
    const selectionKey=JSON.stringify([...this._selectedLights].sort());
    if(area._selectionKey!==selectionKey){area._selectionKey=selectionKey;rail.scrollLeft=0;}
    const scroll=rail.scrollLeft,changed=rail._content!==tiles;
    this._patchSceneButtons(rail,tiles);this._patchSceneButtons(toolbar,tools);this._patchSceneButtons(scripts,buttons);
    if(changed)rail.scrollLeft=scroll;
    rail.hidden=!tiles;scripts.hidden=!buttons;header.hidden=!tiles&&!tools;
    area.querySelector('.scene-strip-title').textContent=tiles?'Scenes':save?'Scenes':'Colors';
    toolbar.hidden=!tools;
    area.hidden=!tiles&&!tools&&!buttons;
    if(!area.hidden&&tiles&&(changed||!this._scenePreviewLastScan||Date.now()-this._scenePreviewLastScan>60000))this._scheduleScenePreviews();
    // Scenes can appear or go while nothing else on the card changes: keep
    // the strip-alone state of the controls block in step with the list.
    const container=area.parentElement,scenesOnly=this._scenesOnly();
    if(container&&container.classList.contains('scenes-only')!==scenesOnly){
      if(container===this._els.controlsBelow){
        container.classList.toggle('visible',this._controlsWanted()||scenesOnly);
        container.classList.toggle('scenes-only',scenesOnly);
      }else this._syncFloatingControls();
    }
  }

  async _applyGroupPreset(index) {
    const preset = this._config.group_presets?.[index];
    if (!preset || !this._groupPresetMatches(preset) || !this._groupPresetAvailable(preset)) return false;
    // Per-entity payloads, batched only when identical. No implicit group expansion.
    const batches = new Map();
    for (const [id,{state,...data}] of Object.entries(preset.states)) {
      const service = state === 'off' ? 'turn_off' : 'turn_on';
      const key = JSON.stringify([service,data]);
      if (!batches.has(key)) batches.set(key,{service,data,ids:[]});
      batches.get(key).ids.push(id);
    }
    this._captureUndo('combination',Object.keys(preset.states));
    const results = await Promise.allSettled([...batches.values()].map(async ({service,data,ids}) =>
      this._svc('light',service,{...data,entity_id:ids})));
    if (results.some(r => r.status === 'rejected')) {
      this._announce('Combination partially or completely failed: '+preset.name);
      console.warn('[spatial-light-card] combination failed',results.filter(r => r.status === 'rejected'));
      return false;
    }
    this._announceApplied(preset.name,Object.keys(preset.states));
    return true;
  }

  _renderPresetsContent(forBelow = false) {
    const colorHtml = this._renderColorPresets();
    const tempHtml = this._renderTemperaturePresets();
    // The adaptive preset lives in the effect block: it's a mode button, not
    // a color swatch, and shares the effect-preset look and separators.
    const effectHtml = this._renderEffectPresets() + this._renderAdaptivePreset();
    if (!colorHtml && !tempHtml && !effectHtml) return '';
    // Separate banks are layout-transparent on desktop. On phones, dynamic
    // live swatches and modes cannot reflow the saved palette or main controls.
    if (forBelow) {
      const colors = colorHtml.match(/<div class="color-preset[^>]*><\/div>/g) || [];
      const saved = colors.filter(h => !h.includes('data-preset-rgb=')).join('');
      const live = colors.filter(h => h.includes('data-preset-rgb=')).join('');
      const temperatureSeparator = colorHtml && tempHtml
        ? '<div class="preset-separator" aria-hidden="true"></div>' : '';
      const effectSeparator = (colorHtml || tempHtml) && effectHtml
        ? '<div class="preset-separator effect-separator" aria-hidden="true"></div>' : '';
      return (saved ? `<div class="preset-bank preset-bank-saved">${saved}</div>` : '')
        + (live || tempHtml ? `<div class="preset-bank preset-bank-live">${live}${temperatureSeparator}${tempHtml}</div>` : '')
        + effectSeparator
        + (effectHtml ? `<div class="preset-bank preset-bank-effects">${effectHtml}</div>` : '');
    }
    let html = colorHtml || '';
    if (colorHtml && tempHtml) {
      html += '<div class="preset-separator" aria-hidden="true"></div>';
    }
    html += tempHtml || '';
    const beforeEffect = colorHtml || tempHtml;
    if (beforeEffect && effectHtml) {
      // On phones this separator becomes a line break so the effect/mode
      // buttons form their own row under the colour dots (see mobile CSS).
      html += '<div class="preset-separator effect-separator" aria-hidden="true"></div>';
    }
    html += effectHtml || '';
    return html;
  }

  _updateSeparatorVisibility() {
    if (!this.shadowRoot) return;
    // The power separator sits in the non-wrapping .presets-row and is
    // governed by CSS (.has-presets / :first-child), not by row measurement.
    this.shadowRoot.querySelectorAll('.preset-separator:not(.power-separator)').forEach(sep => {
      let prev = sep.previousElementSibling;
      let next = sep.nextElementSibling;
      if (!prev && sep.parentElement.classList.contains('preset-bank')) prev = sep.parentElement.previousElementSibling;
      while (prev?.classList.contains('preset-bank')) prev = prev.lastElementChild;
      while (next?.classList.contains('preset-bank')) next = next.firstElementChild;
      if (!prev || !next) {
        sep.style.display = 'none';
        return;
      }
      // Hide separator first to measure natural layout without its space influence
      sep.style.display = 'none';
      const prevTop = prev.getBoundingClientRect().top;
      const nextTop = next.getBoundingClientRect().top;
      // Only show if the last color preset and first temp preset are on the same row
      if (Math.abs(prevTop - nextTop) <= 2) {
        sep.style.display = '';
      }
    });
  }

  _applyColorWheelSelection(rgb) {
    const controlled = this._getControlledEntities();
    if (controlled.length === 0 || !rgb) return;

    this._captureUndo('color', controlled);
    this._announceApplied('Color', controlled);

    // Cover as many selected lights as possible with Z2M group entities so
    // each group becomes a single Zigbee groupcast; leftover bulbs go out as
    // a per-entity batched call.
    const plan = this._planGroupedDispatch(controlled, 'rgb');
    for (const groupId of plan.groups) {
      this._svc('light', 'turn_on', { entity_id: groupId, rgb_color: rgb })
        .catch(err => console.warn('[spatial-light-card] light.turn_on (rgb, group) failed:', err));
    }
    if (plan.uncovered.length === 0) return;
    const targets = this._getServiceTargets(plan.uncovered, 'rgb');
    if (targets.length === 0) return;
    this._svc('light', 'turn_on', { entity_id: targets, rgb_color: rgb })
      .catch(err => console.warn('[spatial-light-card] light.turn_on (rgb) failed:', err));
  }

  /** ---------- Gesture preview (nothing is sent before release) ---------- */

  /**
   * The state the plan draws for an entity. While the colour wheel or a
   * slider is being dragged the card sends nothing: one command per gesture,
   * because a stream of commands floods Zigbee and similar networks. The
   * value under the pointer is drawn here instead. Only drawing code reads
   * this; service calls, undo and the controls use the reported state.
   */
  _visualState(id) {
    const preview = this._gesturePreview;
    return (preview && preview.states.get(id)) || this._hass?.states?.[id];
  }

  /**
   * Draw `value` on the plan as if it had been applied to the controlled
   * lights. kind: 'color' ([r, g, b]), 'temperature' (kelvin) or
   * 'brightness' (0-255, honouring `relative_brightness`).
   */
  _previewGesture(kind, value) {
    if (!this._hass || value == null) return;
    const controlled = this._getControlledEntities();
    if (controlled.length === 0) return;
    const capability = kind === 'color' ? 'rgb' : kind === 'temperature' ? 'color_temp' : 'brightness';
    const targets = this._getServiceTargets(this._expandUndoTargets(controlled), capability);
    let relative = null;
    if (kind === 'brightness' && this._config.relative_brightness) {
      const ids = this._relativeBrightnessTargets(controlled);
      const scaled = SpatialLightColorCard.scaleBrightnessRatios(this._relativeBrightnessLevels(ids), value);
      relative = new Map(ids.map((id, i) => [id, scaled[i]]));
    }
    const old = this._gesturePreview;
    // A gesture that starts before Home Assistant has reported the previous
    // one builds on what was asked for, not on the stale report.
    const states = new Map(old ? old.states : []);
    for (const id of targets) {
      const base = states.get(id) || this._hass.states[id];
      const attributes = { ...base.attributes };
      let state = 'on';
      if (kind === 'color') {
        attributes.rgb_color = value;
        attributes.color_mode = 'rgb';
      } else if (kind === 'temperature') {
        attributes.rgb_color = this._kelvinToRgb(value);
        attributes.color_temp_kelvin = value;
        attributes.color_mode = 'color_temp';
      } else {
        const level = relative && relative.has(id) ? relative.get(id) : value;
        if (level <= 0) state = 'off'; else attributes.brightness = level;
      }
      states.set(id, { ...base, state, attributes });
    }
    if (this._previewTimer != null) { clearTimeout(this._previewTimer); this._previewTimer = null; }
    this._gesturePreview = { states, committed: false };
    this._schedulePreviewPaint(states.keys());
  }

  /**
   * The gesture ended and its command went out: keep showing the asked-for
   * value until Home Assistant reports each light (see `_settleGesturePreview`),
   * so the plan does not flash back to the old state in between. Lights that
   * never report fall back to the truth after PREVIEW_HOLD_MS.
   */
  _commitGesturePreview() {
    const preview = this._gesturePreview;
    if (!preview) return;
    preview.committed = true;
    if (this._previewTimer != null) clearTimeout(this._previewTimer);
    this._previewTimer = setTimeout(() => {
      this._previewTimer = null;
      this._clearGesturePreview();
    }, SpatialLightColorCard.PREVIEW_HOLD_MS);
  }

  /** Called from `set hass`: a previewed light that Home Assistant has now reported shows the report. */
  _settleGesturePreview(prev, next) {
    const preview = this._gesturePreview;
    if (!preview || !preview.committed) return;
    for (const id of [...preview.states.keys()]) {
      if (prev.states[id] !== next.states[id]) preview.states.delete(id);
    }
    if (preview.states.size === 0) {
      if (this._previewTimer != null) { clearTimeout(this._previewTimer); this._previewTimer = null; }
      this._gesturePreview = null;
    }
  }

  /** Abandon the preview (gesture cancelled, or its hold ran out) and redraw the reported state. */
  _clearGesturePreview() {
    if (this._previewTimer != null) { clearTimeout(this._previewTimer); this._previewTimer = null; }
    const preview = this._gesturePreview;
    if (!preview) return;
    this._gesturePreview = null;
    this._schedulePreviewPaint(preview.states.keys());
  }

  _schedulePreviewPaint(ids) {
    this._previewDirty ||= new Set();
    for (const id of ids) this._previewDirty.add(id);
    if (this._previewRaf != null || typeof requestAnimationFrame !== 'function') return;
    this._previewRaf = requestAnimationFrame(() => {
      this._previewRaf = null;
      const dirty = this._previewDirty;
      this._previewDirty = null;
      if (this.isConnected && this.shadowRoot && dirty && dirty.size) this.updateLights(true, dirty);
    });
  }

  /** ---------- Large color wheel (long-press) ---------- */
  _openLargeColorWheel() {
    this._largeColorWheelOpen = true;
    this._largeColorWheelOpenedAt = Date.now();
    // The overlay close-on-backdrop logic uses `_largeWheelBackdropArmed`,
    // which only flips true on a fresh pointerdown directly on the backdrop.
    // The long-press release that opened this overlay isn't a pointerdown on
    // the overlay (the original pointerdown was on the mini wheel before the
    // overlay even existed), so the synthesized click is automatically ignored.
    this._largeWheelBackdropArmed = false;
    const overlay = this._els.colorWheelOverlay;
    if (!overlay) return;

    overlay.classList.add('visible');
    this._syncOverlayState();

    // Set initial swatch color from current light state
    const swatch = this._els.colorWheelPreviewSwatch;
    if (swatch) {
      const controlled = this._getControlledEntities();
      let initColor = null;
      for (const id of controlled) {
        const st = this._hass?.states?.[id];
        if (st && st.state === 'on' && Array.isArray(st.attributes.rgb_color)) {
          initColor = st.attributes.rgb_color;
          break;
        }
      }
      if (initColor) {
        swatch.style.background = `rgb(${initColor[0]},${initColor[1]},${initColor[2]})`;
      }
    }

    // Draw the large color wheel
    const canvas = this._els.colorWheelLarge;
    if (canvas) {
      const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb) => setTimeout(cb, 16);
      raf(() => this._drawLargeColorWheel(canvas));
    }

    this._bindLargeColorWheelEvents();
  }

  _closeLargeColorWheel() {
    this._largeColorWheelOpen = false;
    const overlay = this._els.colorWheelOverlay;
    if (!overlay) return;

    overlay.classList.remove('visible');
    this._syncOverlayState();

    // Hide magnifier
    const mag = this._els.colorWheelMagnifier;
    if (mag) mag.classList.remove('visible');
    this._largeWheelGesture = null;
  }

  _drawLargeColorWheel(canvas) {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) ? window.devicePixelRatio : 1;
    const fallbackSize = 512;
    const cssSize = Math.max(rect.width, rect.height) > 0
      ? Math.min(rect.width || fallbackSize, rect.height || fallbackSize)
      : fallbackSize;

    const MAX_CANVAS_SIZE = 4096;
    let pixelSize = Math.max(1, Math.round(cssSize * dpr));
    if (!Number.isFinite(pixelSize) || pixelSize > MAX_CANVAS_SIZE || pixelSize < 1) {
      pixelSize = Math.min(fallbackSize, MAX_CANVAS_SIZE);
    }

    canvas.width = pixelSize;
    canvas.height = pixelSize;
    ctx.clearRect(0, 0, pixelSize, pixelSize);

    const radius = pixelSize / 2;
    const imageData = ctx.createImageData(pixelSize, pixelSize);
    const data = imageData.data;

    const hslToRgb = (h, s, l) => {
      if (s === 0) { const val = Math.round(l * 255); return [val, val, val]; }
      const hue2rgb = (p, q, t) => {
        if (t < 0) t += 1; if (t > 1) t -= 1;
        if (t < 1/6) return p + (q-p)*6*t;
        if (t < 1/2) return q;
        if (t < 2/3) return p + (q-p)*(2/3-t)*6;
        return p;
      };
      const q = l < 0.5 ? l*(1+s) : l+s-l*s;
      const p = 2*l-q;
      return [Math.round(hue2rgb(p,q,h+1/3)*255), Math.round(hue2rgb(p,q,h)*255), Math.round(hue2rgb(p,q,h-1/3)*255)];
    };

    for (let y = 0; y < pixelSize; y++) {
      for (let x = 0; x < pixelSize; x++) {
        const dx = x + 0.5 - radius;
        const dy = y + 0.5 - radius;
        const dist = Math.sqrt(dx*dx + dy*dy);
        if (dist > radius) continue;

        const sat = Math.min(1, dist / radius);
        const hue = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
        const lightness = 0.45 + (1-sat) * 0.35;
        const [r, g, b] = hslToRgb(hue/360, sat, lightness);

        const idx = (y * pixelSize + x) * 4;
        data[idx] = r; data[idx+1] = g; data[idx+2] = b; data[idx+3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);

    ctx.save();
    ctx.lineWidth = Math.max(1, 1.5 * dpr);
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.beginPath();
    ctx.arc(radius, radius, radius - ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  _getLargeWheelColorAtEvent(e) {
    const canvas = this._els.colorWheelLarge;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) * (canvas.width / rect.width);
    const y = (e.clientY - rect.top) * (canvas.height / rect.height);

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    // Clamp to canvas bounds — Firefox throws IndexSizeError when sx === width.
    const px = Math.max(0, Math.min(canvas.width - 1, Math.floor(x)));
    const py = Math.max(0, Math.min(canvas.height - 1, Math.floor(y)));
    let imageData;
    try { imageData = ctx.getImageData(px, py, 1, 1); }
    catch (_) { return null; }
    const [r, g, b, a] = imageData.data;
    if (a === 0) return null;
    return [r, g, b];
  }

  _updateMagnifier(e) {
    const canvas = this._els.colorWheelLarge;
    const magnifier = this._els.colorWheelMagnifier;
    const magCanvas = this._els.colorWheelMagnifierCanvas;
    if (!canvas || !magnifier || !magCanvas) return;

    const rect = canvas.getBoundingClientRect();
    const canvasX = (e.clientX - rect.left) * (canvas.width / rect.width);
    const canvasY = (e.clientY - rect.top) * (canvas.height / rect.height);

    // Position magnifier above the touch/pointer point
    const magSize = 110;
    const offset = 80;
    let magX = e.clientX - magSize / 2;
    let magY = e.clientY - magSize - offset;

    // Keep on screen - flip below if too high
    if (magY < 8) magY = e.clientY + offset / 2;
    if (magX < 8) magX = 8;
    if (magX + magSize > window.innerWidth - 8) magX = window.innerWidth - magSize - 8;

    magnifier.style.left = magX + 'px';
    magnifier.style.top = magY + 'px';
    magnifier.classList.add('visible');

    // Draw zoomed view on magnifier canvas
    const magCtx = magCanvas.getContext('2d');
    if (!magCtx) return;

    const zoom = 6;
    const srcSize = magCanvas.width / zoom;
    const sx = canvasX - srcSize / 2;
    const sy = canvasY - srcSize / 2;

    magCtx.clearRect(0, 0, magCanvas.width, magCanvas.height);
    magCtx.imageSmoothingEnabled = false;

    // Clip to circle
    magCtx.save();
    magCtx.beginPath();
    magCtx.arc(magCanvas.width / 2, magCanvas.height / 2, magCanvas.width / 2, 0, Math.PI * 2);
    magCtx.clip();

    magCtx.drawImage(canvas, sx, sy, srcSize, srcSize, 0, 0, magCanvas.width, magCanvas.height);
    magCtx.restore();

    // Draw crosshair
    const cx = magCanvas.width / 2;
    const cy = magCanvas.height / 2;
    magCtx.save();
    magCtx.strokeStyle = 'rgba(255,255,255,0.85)';
    magCtx.lineWidth = 1.5;

    // Horizontal arms
    magCtx.beginPath();
    magCtx.moveTo(cx - 14, cy); magCtx.lineTo(cx - 5, cy);
    magCtx.moveTo(cx + 5, cy); magCtx.lineTo(cx + 14, cy);
    magCtx.stroke();

    // Vertical arms
    magCtx.beginPath();
    magCtx.moveTo(cx, cy - 14); magCtx.lineTo(cx, cy - 5);
    magCtx.moveTo(cx, cy + 5); magCtx.lineTo(cx, cy + 14);
    magCtx.stroke();

    // Center dot
    magCtx.fillStyle = 'rgba(255,255,255,0.95)';
    magCtx.beginPath();
    magCtx.arc(cx, cy, 2, 0, Math.PI * 2);
    magCtx.fill();

    // Dark outline for visibility on bright colors
    magCtx.strokeStyle = 'rgba(0,0,0,0.4)';
    magCtx.lineWidth = 0.75;
    magCtx.beginPath();
    magCtx.moveTo(cx - 14, cy); magCtx.lineTo(cx - 5, cy);
    magCtx.moveTo(cx + 5, cy); magCtx.lineTo(cx + 14, cy);
    magCtx.moveTo(cx, cy - 14); magCtx.lineTo(cx, cy - 5);
    magCtx.moveTo(cx, cy + 5); magCtx.lineTo(cx, cy + 14);
    magCtx.stroke();

    magCtx.restore();

    // Update magnifier border color to match selected color
    const color = this._getLargeWheelColorAtEvent(e);
    if (color) {
      magnifier.style.borderColor = `rgb(${color[0]},${color[1]},${color[2]})`;
    }
  }

  _bindLargeColorWheelEvents() {
    const canvas = this._els.colorWheelLarge;
    const overlay = this._els.colorWheelOverlay;
    const doneBtn = this.shadowRoot?.getElementById('colorWheelDoneBtn');
    const swatch = this._els.colorWheelPreviewSwatch;

    if (!canvas) return;

    // Avoid double-binding
    if (canvas._largeBound) return;
    canvas._largeBound = true;

    canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try { e.target.setPointerCapture?.(e.pointerId); } catch (_) { /* pointer may already be gone */ }

      const color = this._getLargeWheelColorAtEvent(e);
      this._largeWheelGesture = { pointerId: e.pointerId, pendingColor: color };

      // Swatch and plan preview only — nothing is sent to the lights yet
      if (color && swatch) {
        swatch.style.background = `rgb(${color[0]},${color[1]},${color[2]})`;
        swatch.style.borderColor = `rgba(255,255,255,0.5)`;
      }
      if (color) this._previewGesture('color', color);
      this._updateMagnifier(e);
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!this._largeWheelGesture || this._largeWheelGesture.pointerId !== e.pointerId) return;
      e.preventDefault();

      const color = this._getLargeWheelColorAtEvent(e);
      if (color) {
        this._largeWheelGesture.pendingColor = color;
        // Swatch and plan preview only — nothing is sent during the drag
        if (swatch) swatch.style.background = `rgb(${color[0]},${color[1]},${color[2]})`;
        this._previewGesture('color', color);
      }
      this._updateMagnifier(e);
    });

    canvas.addEventListener('pointerup', (e) => {
      e.target.releasePointerCapture?.(e.pointerId);

      // Apply the final selected color to lights only if pointer ended inside the wheel
      const gesture = this._largeWheelGesture;
      this._largeWheelGesture = null;
      const color = gesture && gesture.pendingColor ? this._getLargeWheelColorAtEvent(e) : null;
      if (color) {
        this._previewGesture('color', color);
        this._applyColorWheelSelection(color);
        this._commitGesturePreview();
        if (swatch) swatch.style.background = `rgb(${color[0]},${color[1]},${color[2]})`;
      } else {
        this._clearGesturePreview();
      }

      // Hide magnifier
      const mag = this._els.colorWheelMagnifier;
      if (mag) mag.classList.remove('visible');
    });

    canvas.addEventListener('pointercancel', (e) => {
      e.target.releasePointerCapture?.(e.pointerId);
      this._largeWheelGesture = null;
      this._clearGesturePreview();

      const mag = this._els.colorWheelMagnifier;
      if (mag) mag.classList.remove('visible');
    });

    // Close on backdrop click — but only when a deliberate pointerdown landed
    // on the overlay backdrop itself. The long-press that opened this overlay
    // was a pointerdown on the mini wheel; the synthesized click after the
    // user's release also targets the backdrop, but we never saw a backdrop
    // pointerdown for it, so this check filters it out. Movement / no-movement
    // doesn't matter — what matters is that a pointer was deliberately put
    // down on the backdrop here.
    if (overlay) {
      overlay.addEventListener('pointerdown', (e) => {
        // Only count pointers that land directly on the backdrop, not on the
        // canvas, swatch, hint, or done button.
        if (e.target === overlay) {
          this._largeWheelBackdropArmed = true;
        }
      });
      overlay.addEventListener('click', (e) => {
        if (e.target !== overlay) return;
        if (!this._largeWheelBackdropArmed) return;
        this._largeWheelBackdropArmed = false;
        this._closeLargeColorWheel();
      });
    }

    // Done button
    if (doneBtn) {
      doneBtn.addEventListener('click', () => this._closeLargeColorWheel());
    }
  }

  _applyTemperaturePreset(kelvin) {
    const controlled = this._getControlledEntities();
    if (controlled.length === 0 || !Number.isFinite(kelvin)) return;

    this._captureUndo('temperature', controlled);
    const plan = this._planGroupedDispatch(controlled, 'color_temp');
    for (const groupId of plan.groups) {
      this._svc('light', 'turn_on', { entity_id: groupId, color_temp_kelvin: kelvin })
        .catch(err => console.warn('[spatial-light-card] light.turn_on (color_temp, group) failed:', err));
    }
    if (plan.uncovered.length > 0) {
      const targets = this._getServiceTargets(plan.uncovered, 'color_temp');
      if (targets.length > 0) {
        this._svc('light', 'turn_on', { entity_id: targets, color_temp_kelvin: kelvin })
          .catch(err => console.warn('[spatial-light-card] light.turn_on (color_temp) failed:', err));
      }
    }

    // Update slider to reflect the new temp
    if (this._els.temperatureSlider) {
      this._els.temperatureSlider.value = String(kelvin);
      this._updateSliderVisual(this._els.temperatureSlider);
    }
    if (this._els.temperatureValue) {
      this._els.temperatureValue.textContent = `${kelvin}K`;
    }
    this._announceApplied(`${kelvin} Kelvin`, controlled);
  }

  _applyEffectPreset(effectName) {
    if (!effectName) return;
    const preset = (this._config.effect_presets || []).find(p => p.effect === effectName);
    const restrictedLights = preset && preset.lights && preset.lights.length > 0 ? new Set(preset.lights) : null;

    let targets;
    if (this._selectedLights.size > 0) {
      // User explicitly selected lights — intersect with restriction
      targets = [...this._selectedLights];
      if (restrictedLights) targets = targets.filter(id => restrictedLights.has(id));
    } else if (restrictedLights) {
      // Nothing selected but preset is restricted — apply to all restricted lights
      targets = [...restrictedLights];
    } else {
      // Nothing selected, no restriction — apply to all canvas entities
      targets = [...(this._config.entities || [])];
    }
    if (targets.length === 0) return;

    // Filter to available `light.*` entities that actually expose this effect.
    // Effects vary per bulb so this can't always be a single batched call;
    // however, lights that share an effect_list usually accept a batched call.
    const supported = targets.filter(entity_id => {
      if (!entity_id.startsWith('light.')) return false;
      if (!this._isEntityAvailable(entity_id)) return false;
      const st = this._hass?.states?.[entity_id];
      const effectList = st && st.attributes.effect_list;
      return Array.isArray(effectList) && effectList.includes(effectName);
    });
    if (supported.length === 0) return;
    this._captureUndo('effect', supported);
    // Try to cover the supporting subset with Z2M groups; remaining bulbs
    // go via the batched effect call.
    const plan = this._planGroupedDispatch(supported, 'effect', effectName);
    for (const groupId of plan.groups) {
      this._svc('light', 'turn_on', { entity_id: groupId, effect: effectName })
        .catch(err => console.warn('[spatial-light-card] light.turn_on (effect, group) failed:', err));
    }
    const leftover = plan.uncovered.filter(id => supported.includes(id));
    if (leftover.length > 0) {
      this._svc('light', 'turn_on', { entity_id: leftover, effect: effectName })
        .catch(err => console.warn('[spatial-light-card] light.turn_on (effect) failed:', err));
    }
    this._announceApplied(`Effect ${effectName}`, supported);
  }

  _handleBrightnessInput(e) {
    const val = parseInt(e.target.value, 10);
    if (e.target.dataset.ignoreChange === 'true') {
      e.target.value = e.target.dataset.startValue || e.target.value;
      this._updateSliderVisual(e.target);
      return;
    }
    if (this._els.brightnessValue) this._els.brightnessValue.textContent = `${Math.round((val / 255) * 100)}%`;
    this._updateSliderVisual(this._els.brightnessSlider);
    this._pendingBrightness = val;
    this._previewGesture('brightness', val);
  }

  _relativeBrightnessTargets(controlled) {
    const leaves=this._expandLightMembers(controlled.filter(id=>id.startsWith('light.')));
    return leaves?[...leaves].filter(id=>this._getServiceTargets([id],'brightness').length):[];
  }

  static scaleBrightnessRatios(levels,target) {
    if(!levels.length)return [];
    const max=Math.max(1,...levels);
    return levels.map(v=>target===0?0:Math.max(1,Math.min(255,Math.round(v*target/max))));
  }

  _relativeBrightnessLevels(ids) {
    const key=JSON.stringify(ids.slice().sort());
    this._lastRelativeLevels ||= new Map();
    const read=id=>{
      const st=this._hass?.states?.[id],b=st?.attributes?.brightness;
      if(st?.state==='on'&&Number.isFinite(b)&&b>0){this._lastRelativeLevels.set(id,b);return b;}
      return this._lastRelativeLevels.get(id)||(Number.isFinite(b)&&b>0?b:255);
    };
    const now=Date.now(),prior=this._relativeBrightnessBasis;
    if(prior?.key===key&&now-prior.at<1200)return ids.map(id=>prior.levels[id]);
    const levels=Object.fromEntries(ids.map(id=>[id,read(id)]));
    this._relativeBrightnessBasis={key,levels,at:now};
    return ids.map(id=>levels[id]);
  }

  _applyRelativeBrightness(controlled,b) {
    const ids=this._relativeBrightnessTargets(controlled);
    if(!ids.length){this._announce('Cannot verify the individual lights in this group');return;}
    const levels=this._relativeBrightnessLevels(ids),scaled=SpatialLightColorCard.scaleBrightnessRatios(levels,b);
    this._relativeBrightnessBasis.at=Date.now();
    this._captureUndo('brightness',ids);
    const groups=new Map();
    ids.forEach((id,i)=>{const v=scaled[i];if(!groups.has(v))groups.set(v,[]);groups.get(v).push(id);});
    for(const [brightness,targets] of groups){
      const plan=this._planGroupedDispatch(targets,'brightness');
      for(const id of plan.groups)this._svc('light',brightness?'turn_on':'turn_off',brightness?{entity_id:id,brightness}:{entity_id:id}).catch(console.warn);
      if(plan.uncovered.length)this._svc('light',brightness?'turn_on':'turn_off',brightness?{entity_id:plan.uncovered,brightness}:{entity_id:plan.uncovered}).catch(console.warn);
    }
    // Only explain the surprising outcome when it actually occurs, once
    // per card instance. Use HA's native transient toast; no layout changes.
    if(b>=254&&scaled.some(v=>v<254)&&!this._relativeBrightnessHintShown){
      this._relativeBrightnessHintShown=true;
      const message='Relative brightness: the brightest light is at 100%; others stay proportionally dimmer.';
      this.dispatchEvent(new CustomEvent('hass-notification',{detail:{message},bubbles:true,composed:true}));
      this._announce(message);
    }
  }

  _updateRelativeBrightnessHint(controlled) {
    const slider=this._els.brightnessSlider,value=this._els.brightnessValue;
    if(!slider)return;
    const relative=this._config.relative_brightness&&this._relativeBrightnessTargets(controlled).length>1;
    const hint=relative?'Relative brightness: 100% means the brightest light; others keep their relative levels.':'';
    for(const el of [slider,value]){
      if(!el)continue;
      if(hint){if(el.title!==hint)el.title=hint;}
      else if(el.hasAttribute('title'))el.removeAttribute('title');
    }
    if(hint){if(slider.getAttribute('aria-description')!==hint)slider.setAttribute('aria-description',hint);}
    else slider.removeAttribute('aria-description');
  }

  _handleBrightnessChange() {
    if (this._pendingBrightness == null) return;
    if (this._els.brightnessSlider && this._els.brightnessSlider.dataset.ignoreChange === 'true') {
      this._pendingBrightness = null;
      return;
    }
    const controlled = this._getControlledEntities();
    if (controlled.length === 0) { this._pendingBrightness = null; return; }

    const b = this._pendingBrightness;
    this._pendingBrightness = null;
    if(this._config.relative_brightness){this._applyRelativeBrightness(controlled,b);return;}
    this._captureUndo('brightness', controlled);
    const plan = this._planGroupedDispatch(controlled, 'brightness');
    for (const groupId of plan.groups) {
      this._svc('light', 'turn_on', { entity_id: groupId, brightness: b })
        .catch(err => console.warn('[spatial-light-card] light.turn_on (brightness, group) failed:', err));
    }
    if (plan.uncovered.length === 0) return;
    const targets = this._getServiceTargets(plan.uncovered, 'brightness');
    if (targets.length === 0) return;
    this._svc('light', 'turn_on', { entity_id: targets, brightness: b })
      .catch(err => console.warn('[spatial-light-card] light.turn_on (brightness) failed:', err));
  }

  _handleTemperatureInput(e) {
    const k = parseInt(e.target.value, 10);
    if (e.target.dataset.ignoreChange === 'true') {
      e.target.value = e.target.dataset.startValue || e.target.value;
      this._updateSliderVisual(e.target);
      return;
    }
    if (this._els.temperatureValue) this._els.temperatureValue.textContent = `${k}K`;
    this._updateSliderVisual(this._els.temperatureSlider);
    this._pendingTemperature = k;
    this._previewGesture('temperature', k);
  }
  _handleTemperatureChange() {
    if (this._pendingTemperature == null) return;
    if (this._els.temperatureSlider && this._els.temperatureSlider.dataset.ignoreChange === 'true') {
      this._pendingTemperature = null;
      return;
    }
    const controlled = this._getControlledEntities();
    if (controlled.length === 0) { this._pendingTemperature = null; return; }

    const k = this._pendingTemperature;
    this._pendingTemperature = null;
    this._captureUndo('temperature', controlled);
    const plan = this._planGroupedDispatch(controlled, 'color_temp');
    for (const groupId of plan.groups) {
      this._svc('light', 'turn_on', { entity_id: groupId, color_temp_kelvin: k })
        .catch(err => console.warn('[spatial-light-card] light.turn_on (color_temp, group) failed:', err));
    }
    if (plan.uncovered.length === 0) return;
    const targets = this._getServiceTargets(plan.uncovered, 'color_temp');
    if (targets.length === 0) return;
    this._svc('light', 'turn_on', { entity_id: targets, color_temp_kelvin: k })
      .catch(err => console.warn('[spatial-light-card] light.turn_on (color_temp) failed:', err));
  }

  _requestColorWheelDraw(force = false) {
    // Coalesce multiple requests into a single frame, but accumulate force —
    // a `force=true` request must take effect even if a non-force request
    // was already pending. Otherwise an explicit "the canvas is fresh and
    // empty" caller can be dropped, leaving the wheel unpainted.
    this._colorWheelPendingForce = (this._colorWheelPendingForce || false) || force;
    if (this._colorWheelFrame) return;
    const schedule = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame
      : (cb) => setTimeout(cb, 16);
    const cancel = typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : clearTimeout;
    this._colorWheelCancel = cancel;
    this._colorWheelFrame = schedule(() => {
      this._colorWheelFrame = null;
      const eff = this._colorWheelPendingForce;
      this._colorWheelPendingForce = false;
      this.drawColorWheel(eff);
    });
  }

  drawColorWheel(force = false) {
    const canvas = this._els.colorWheel;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    // If the canvas isn't laid out yet (e.g. controls just toggled visible,
    // tab was hidden when this fired, ResizeObserver hasn't fired yet),
    // re-arm for the next frame instead of giving up. Without this the wheel
    // can stay blank until something else triggers another draw request.
    // Cap the retry count so we don't spin forever when the canvas is
    // intentionally never displayed (e.g. no selection / no default_entity /
    // no always_show_controls). The ResizeObserver on the canvas will still
    // fire when it eventually gets a real size, kicking off a fresh request.
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      this._colorWheelZeroRetries = (this._colorWheelZeroRetries || 0) + 1;
      if (this._colorWheelZeroRetries < 60 && typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => this._requestColorWheelDraw(force));
      }
      return;
    }
    this._colorWheelZeroRetries = 0;

    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) ? window.devicePixelRatio : 1;
    const fallbackSize = Number(canvas.getAttribute('width')) || 256;
    const cssSize = Math.max(rect.width, rect.height) > 0
      ? Math.min(rect.width || fallbackSize, rect.height || fallbackSize)
      : fallbackSize;

    // Ensure pixelSize is within safe bounds to prevent OOM
    // Max dimension: 4096px (reasonable for canvas operations)
    const MAX_CANVAS_SIZE = 4096;
    let pixelSize = Math.max(1, Math.round(cssSize * dpr));

    // Validate pixelSize is finite and within safe range
    if (!Number.isFinite(pixelSize) || pixelSize > MAX_CANVAS_SIZE || pixelSize < 1) {
      console.warn(`Invalid canvas dimensions calculated: ${pixelSize}. Using fallback.`);
      pixelSize = Math.min(fallbackSize, MAX_CANVAS_SIZE);
    }

    if (canvas.width !== pixelSize || canvas.height !== pixelSize) {
      canvas.width = pixelSize;
      canvas.height = pixelSize;
    } else if (!force && this._colorWheelLastSize && this._colorWheelLastSize.pixelSize === pixelSize && this._colorWheelLastSize.dpr === dpr) {
      return;
    }

    this._colorWheelLastSize = { pixelSize, dpr };

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const radius = pixelSize / 2;
    const imageData = ctx.createImageData(pixelSize, pixelSize);
    const data = imageData.data;

    const hslToRgb = (h, s, l) => {
      if (s === 0) {
        const val = Math.round(l * 255);
        return [val, val, val];
      }
      const hue2rgb = (p, q, t) => {
        if (t < 0) t += 1;
        if (t > 1) t -= 1;
        if (t < 1 / 6) return p + (q - p) * 6 * t;
        if (t < 1 / 2) return q;
        if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
        return p;
      };
      const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      const p = 2 * l - q;
      const r = hue2rgb(p, q, h + 1 / 3);
      const g = hue2rgb(p, q, h);
      const b = hue2rgb(p, q, h - 1 / 3);
      return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
    };

    for (let y = 0; y < pixelSize; y += 1) {
      for (let x = 0; x < pixelSize; x += 1) {
        const dx = x + 0.5 - radius;
        const dy = y + 0.5 - radius;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist > radius) continue;

        const sat = Math.min(1, dist / radius);
        const hue = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
        const lightness = 0.45 + (1 - sat) * 0.35;
        const [r, g, b] = hslToRgb(hue / 360, sat, lightness);

        const idx = (y * pixelSize + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);

    ctx.save();
    ctx.lineWidth = Math.max(1, 1.5 * dpr);
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.beginPath();
    ctx.arc(radius, radius, radius - ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  /** ---------- Glow updates ---------- */

  /**
   * Build gradient stops based on falloff mode and optional custom stops.
   * Returns a CSS gradient string fragment for rgba(r,g,b,...) stops.
   */
  _buildGlowGradientStops(r, g, b, falloff, customStops) {
    // Custom stops take priority
    if (customStops && customStops.length >= 2) {
      return customStops.map(([pos, op]) =>
        `rgba(${r},${g},${b},${op.toFixed(3)}) ${pos}%`
      ).join(', ');
    }

    // Preset falloff curves
    switch (falloff) {
      case 'linear':
        return [
          `rgba(${r},${g},${b},0.8) 0%`,
          `rgba(${r},${g},${b},0.4) 50%`,
          `transparent 100%`,
        ].join(', ');
      case 'exponential':
        return [
          `rgba(${r},${g},${b},0.95) 0%`,
          `rgba(${r},${g},${b},0.6) 15%`,
          `rgba(${r},${g},${b},0.2) 40%`,
          `rgba(${r},${g},${b},0.04) 70%`,
          `transparent 100%`,
        ].join(', ');
      case 'sharp':
        return [
          `rgba(${r},${g},${b},1) 0%`,
          `rgba(${r},${g},${b},0.8) 20%`,
          `rgba(${r},${g},${b},0.15) 50%`,
          `transparent 75%`,
        ].join(', ');
      case 'uniform':
        // Solid fill — constant color everywhere. Edge softness is handled
        // by the mask (custom shapes) or blur (other shapes).
        return `rgba(${r},${g},${b},1) 0%, rgba(${r},${g},${b},1) 100%`;
      default: // 'smooth'
        return [
          `rgba(${r},${g},${b},0.9) 0%`,
          `rgba(${r},${g},${b},0.35) 30%`,
          `rgba(${r},${g},${b},0.08) 65%`,
          `transparent 100%`,
        ].join(', ');
    }
  }

  /**
   * Apply edge softness masking to a glow element.
   * Uses CSS mask-image gradients to feather the edges of directional shapes.
   */
  _applyEdgeSoftness(glowEl, gc, isDirectional) {
    if (gc.edge_softness <= 0) {
      glowEl.style.maskImage = '';
      glowEl.style.webkitMaskImage = '';
      glowEl.style.maskComposite = '';
      glowEl.style.webkitMaskComposite = '';
      return;
    }

    const s = gc.edge_softness;

    if (isDirectional) {
      // For directional shapes (cone, beam, spotlight, bar):
      // Horizontal gradient mask fades left/right edges
      const edgeFade = s * 30; // % from each edge that fades
      const hMask = `linear-gradient(to right, transparent 0%, black ${edgeFade}%, black ${100 - edgeFade}%, transparent 100%)`;
      // Vertical gradient mask fades the far end
      const farFade = 100 - s * 25;
      const vMask = `linear-gradient(to bottom, black 0%, black ${farFade}%, transparent 100%)`;
      const combined = `${hMask}, ${vMask}`;
      glowEl.style.maskImage = combined;
      glowEl.style.webkitMaskImage = combined;
      glowEl.style.maskComposite = 'intersect';
      glowEl.style.webkitMaskComposite = 'source-in';
    } else {
      // For radial shapes (round, oval): strengthen edge fade via mask
      const innerSolid = Math.max(5, 40 - s * 35);
      const mask = `radial-gradient(ellipse at 50% 50%, black 0%, black ${innerSolid}%, transparent ${80 - s * 20}%)`;
      glowEl.style.maskImage = mask;
      glowEl.style.webkitMaskImage = mask;
      glowEl.style.maskComposite = '';
      glowEl.style.webkitMaskComposite = '';
    }
  }

  /**
   * Update the glow element for a single light based on entity state.
   * Supports multiple glow shapes: cone, round, oval, beam, spotlight, bar.
   * Each shape produces a different visual effect with configurable
   * direction, size, intensity, edge softness, and gradient falloff.
   */
  _updateGlow(lightEl, entityId, state, canvasRect) {
    const glowEl = lightEl.querySelector('.light-glow');
    if (!glowEl) return;

    const [domain] = entityId.split('.');
    const isScene = domain === 'scene';
    const isBinaryDomain = domain === 'switch' || domain === 'input_boolean' || domain === 'binary_sensor';
    const isOn = state.state === 'on' || isScene;
    if (!isOn) {
      glowEl.style.opacity = '0';
      glowEl.style.height = '0';
      glowEl.style.width = '0';
      return;
    }

    const gc = this._getGlowConfig(entityId);
    // Switches, binary sensors, scenes don't have brightness — treat as full (255)
    const brightness = state.attributes.brightness || ((isScene || isBinaryDomain) ? 255 : 0); // 0-255
    const ratio = brightness / 255;

    // Determine the glow color
    let rgb;
    if (gc.color) {
      rgb = this._parseColorToRGB(gc.color);
    }
    if (!rgb) {
      const color = this._resolveEntityColor(entityId, true, state.attributes);
      rgb = this._parseColorToRGB(color);
    }
    if (!rgb) {
      rgb = { r: 255, g: 165, b: 0 }; // fallback orange
    }

    // Scale dimensions with brightness if configured
    const length = gc.scale_with_brightness ? gc.length * Math.max(ratio, 0.1) : gc.length;
    const opacity = gc.scale_with_brightness ? gc.intensity * Math.max(ratio, 0.05) : gc.intensity;
    const { r, g, b } = rgb;

    // Reset shape-specific properties, including the previous wall mask.
    glowEl.style.clipPath = '';
    glowEl.style.borderRadius = '';
    glowEl.style.maskImage='';glowEl.style.webkitMaskImage='';
    glowEl.style.maskComposite='';glowEl.style.webkitMaskComposite='';

    switch (gc.shape) {
      case 'round': {
        // Circular soft glow centered on the light
        const size = gc.width;
        const stops = this._buildGlowGradientStops(r, g, b, gc.falloff, gc.gradient_stops);
        glowEl.style.width = `${size}px`;
        glowEl.style.height = `${size}px`;
        glowEl.style.transform = `translate(-50%, -50%) translateX(${gc.offset_x}px) translateY(${gc.offset_y}px)`;
        glowEl.style.transformOrigin = '50% 50%';
        glowEl.style.borderRadius = '50%';
        glowEl.style.background = `radial-gradient(circle at 50% 50%, ${stops})`;
        this._applyEdgeSoftness(glowEl, gc, false);
        break;
      }

      case 'oval': {
        // Elliptical glow, rotatable via direction
        const stops = this._buildGlowGradientStops(r, g, b, gc.falloff, gc.gradient_stops);
        glowEl.style.width = `${gc.width}px`;
        glowEl.style.height = `${length}px`;
        glowEl.style.transform = `translate(-50%, -50%) translateX(${gc.offset_x}px) translateY(${gc.offset_y}px) rotate(${gc.direction}deg)`;
        glowEl.style.transformOrigin = '50% 50%';
        glowEl.style.borderRadius = '50%';
        glowEl.style.background = `radial-gradient(ellipse at 50% 50%, ${stops})`;
        this._applyEdgeSoftness(glowEl, gc, false);
        break;
      }

      case 'semicone': {
        // Truncated cone — starts with a width at the origin instead of a point.
        // start_width (0-1) controls how wide the near end is relative to the far end.
        // 0 = same as cone (point), 0.5 = near end is half the far end width, 1 = bar-like.
        const sw = gc.start_width > 0 ? gc.start_width : 0.35; // default for semicone shape
        // Near-end inset: interpolate between cone's topInset (sw=0) and 0% full width (sw=1)
        const coneTopInset = 50 - (50 / gc.spread);
        const nearInset = coneTopInset * (1 - sw);
        glowEl.style.clipPath = `polygon(${nearInset}% 0%, ${100 - nearInset}% 0%, 100% 100%, 0% 100%)`;
        const stops = this._buildGlowGradientStops(r, g, b, gc.falloff, gc.gradient_stops);
        glowEl.style.width = `${gc.width}px`;
        glowEl.style.height = `${length}px`;
        glowEl.style.transform = `translateX(-50%) translateY(${gc.offset_y}px) translateX(${gc.offset_x}px) rotate(${gc.direction}deg)`;
        glowEl.style.transformOrigin = '50% 0%';
        // Use an ellipse gradient that's wider at origin to fill the truncated top
        const gradEllipseW = 50 + sw * 40; // wider ellipse for wider start
        glowEl.style.background = `radial-gradient(${gradEllipseW}% 70% at 50% 0%, ${stops})`;
        this._applyEdgeSoftness(glowEl, gc, true);
        break;
      }

      case 'beam': {
        // Narrow directional beam — like cone but with minimal spread
        const effectiveSpread = Math.min(gc.spread, 1.15);
        const topInset = 50 - (50 / effectiveSpread);
        glowEl.style.clipPath = `polygon(${topInset}% 0%, ${100 - topInset}% 0%, 100% 100%, 0% 100%)`;
        const stops = this._buildGlowGradientStops(r, g, b, gc.falloff, gc.gradient_stops);
        glowEl.style.width = `${gc.width}px`;
        glowEl.style.height = `${length}px`;
        glowEl.style.transform = `translateX(-50%) translateY(${gc.offset_y}px) translateX(${gc.offset_x}px) rotate(${gc.direction}deg)`;
        glowEl.style.transformOrigin = '50% 0%';
        glowEl.style.background = `radial-gradient(ellipse at 50% 0%, ${stops})`;
        this._applyEdgeSoftness(glowEl, gc, true);
        break;
      }

      case 'spotlight': {
        // Wide spotlight cone with inherently soft edges
        const effectiveSpread = Math.max(gc.spread, 2.0);
        const topInset = 50 - (50 / effectiveSpread);
        glowEl.style.clipPath = `polygon(${topInset}% 0%, ${100 - topInset}% 0%, 100% 100%, 0% 100%)`;
        // Spotlight uses a softer gradient with wider falloff
        const spotStops = gc.gradient_stops
          ? this._buildGlowGradientStops(r, g, b, gc.falloff, gc.gradient_stops)
          : [
              `rgba(${r},${g},${b},0.85) 0%`,
              `rgba(${r},${g},${b},0.45) 20%`,
              `rgba(${r},${g},${b},0.15) 50%`,
              `rgba(${r},${g},${b},0.04) 75%`,
              `transparent 100%`,
            ].join(', ');
        glowEl.style.width = `${gc.width}px`;
        glowEl.style.height = `${length}px`;
        glowEl.style.transform = `translateX(-50%) translateY(${gc.offset_y}px) translateX(${gc.offset_x}px) rotate(${gc.direction}deg)`;
        glowEl.style.transformOrigin = '50% 0%';
        glowEl.style.background = `radial-gradient(ellipse at 50% 0%, ${spotStops})`;
        // Spotlights always have some edge softness
        const spotGc = gc.edge_softness > 0 ? gc : { ...gc, edge_softness: Math.max(gc.edge_softness, 0.3) };
        this._applyEdgeSoftness(glowEl, spotGc, true);
        break;
      }

      case 'bar': {
        // Rectangular bar glow (no clip-path trapezoid, straight sides)
        const stops = this._buildGlowGradientStops(r, g, b, gc.falloff, gc.gradient_stops);
        glowEl.style.width = `${gc.width}px`;
        glowEl.style.height = `${length}px`;
        glowEl.style.transform = `translateX(-50%) translateY(${gc.offset_y}px) translateX(${gc.offset_x}px) rotate(${gc.direction}deg)`;
        glowEl.style.transformOrigin = '50% 0%';
        // Linear gradient from origin to far end
        glowEl.style.background = `linear-gradient(to bottom, ${stops})`;
        this._applyEdgeSoftness(glowEl, gc, true);
        break;
      }

      case 'custom': {
        // Polar-coordinate custom shape. The user defines [angle°, radius 0-1]
        // points and the shape is smoothly interpolated between them.
        // Falls back to round if custom_shape is not defined or has < 3 points.
        if (!gc.custom_shape || gc.custom_shape.length < 3) {
          // Fallback: treat as round
          const size = gc.width;
          const fbStops = this._buildGlowGradientStops(r, g, b, gc.falloff, gc.gradient_stops);
          glowEl.style.width = `${size}px`;
          glowEl.style.height = `${size}px`;
          glowEl.style.transform = `translate(-50%, -50%) translateX(${gc.offset_x}px) translateY(${gc.offset_y}px) rotate(${gc.direction}deg)`;
          glowEl.style.transformOrigin = '50% 50%';
          glowEl.style.borderRadius = '50%';
          glowEl.style.background = `radial-gradient(circle at 50% 50%, ${fbStops})`;
          this._applyEdgeSoftness(glowEl, gc, false);
          break;
        }

        const size = gc.width;
        const stops = this._buildGlowGradientStops(r, g, b, gc.falloff, gc.gradient_stops);
        glowEl.style.width = `${size}px`;
        glowEl.style.height = `${size}px`;
        glowEl.style.transform = `translate(-50%, -50%) translateX(${gc.offset_x}px) translateY(${gc.offset_y}px) rotate(${gc.direction}deg)`;
        glowEl.style.transformOrigin = '50% 50%';
        glowEl.style.background = `radial-gradient(circle at 50% 50%, ${stops})`;

        if (gc.edge_softness > 0) {
          // Canvas-generated mask: shape-following soft edges with smooth falloff.
          // The mask defines a solid interior and gradual fade at the shape boundary.
          // This replaces clip-path to avoid hard/sharp polygon edges.
          const maskUrl = this._getCustomShapeMaskUrl(gc.custom_shape, gc.edge_softness, size);
          glowEl.style.clipPath = '';
          glowEl.style.maskImage = `url(${maskUrl})`;
          glowEl.style.webkitMaskImage = `url(${maskUrl})`;
          glowEl.style.maskSize = '100% 100%';
          glowEl.style.webkitMaskSize = '100% 100%';
          glowEl.style.maskComposite = '';
          glowEl.style.webkitMaskComposite = '';
        } else {
          // Hard edges via clip-path polygon (more efficient, no canvas needed)
          const polyPoints = this._buildCustomShapePolygon(gc.custom_shape);
          glowEl.style.clipPath = `polygon(${polyPoints})`;
          glowEl.style.maskImage = '';
          glowEl.style.webkitMaskImage = '';
        }
        break;
      }

      default: { // 'cone' — original behavior (also supports start_width for truncated cones)
        const cTopInset = 50 - (50 / gc.spread);
        // Apply start_width: interpolate from pointed (sw=0) to full width (sw=1)
        const nearInset = gc.start_width > 0 ? cTopInset * (1 - gc.start_width) : cTopInset;
        glowEl.style.clipPath = `polygon(${nearInset}% 0%, ${100 - nearInset}% 0%, 100% 100%, 0% 100%)`;
        const stops = this._buildGlowGradientStops(r, g, b, gc.falloff, gc.gradient_stops);
        glowEl.style.width = `${gc.width}px`;
        glowEl.style.height = `${length}px`;
        glowEl.style.transform = `translateX(-50%) translateY(${gc.offset_y}px) translateX(${gc.offset_x}px) rotate(${gc.direction}deg)`;
        glowEl.style.transformOrigin = '50% 0%';
        glowEl.style.background = `radial-gradient(ellipse at 50% 0%, ${stops})`;
        this._applyEdgeSoftness(glowEl, gc, true);
        break;
      }
    }

    glowEl.style.filter = `blur(${gc.blur}px)`;
    glowEl.style.opacity = String(opacity);

    // Apply wall shadow occlusion if walls are configured
    this._applyWallShadows(glowEl, entityId, gc, canvasRect);
  }

  /**
   * Apply wall shadow mask to a glow element. Generates a canvas mask where
   * wall segments block line-of-sight from the light, creating shadow regions.
   * The mask is layered on top of any existing shape mask or clip-path.
   *
   * Uses a cached mask URL per entity. The mask only needs to be regenerated
   * when the wall config, canvas dimensions, or glow config changes — NOT on
   * every brightness/color state update.
   */
  _applyWallShadows(glowEl, entityId, gc, canvasRect) {
    const walls = this._getEffectiveGlowWalls();
    if (!walls || walls.length === 0 || !canvasRect) {
      return;
    }

    const canvasW = canvasRect.width;
    const canvasH = canvasRect.height;

    // Check if we already have a valid cached mask URL for this entity.
    // Wall masks depend on: wall config, light position, glow dimensions, canvas size.
    // None of these change on a typical hass state update (brightness/color change).
    // Build a lightweight version key from the inputs that DO change.
    if (!this._wallMaskPerEntity) this._wallMaskPerEntity = {};
    const pos = this._config.positions[entityId] || { x: 50, y: 50 };
    const glowWRaw = parseFloat(glowEl.style.width) || gc.width;
    const glowHRaw = parseFloat(glowEl.style.height) || gc.length;
    if (glowWRaw <= 0 || glowHRaw <= 0) return;
    // Quantize glow dimensions to 8px buckets. scale_with_brightness sweeps
    // the glow through hundreds of fractional sizes during one slider drag;
    // computing the mask for the bucket size (it gets stretched over the
    // element regardless) turns that sweep into a few cached masks instead
    // of a canvas + PNG encode per brightness step per light. Worst-case
    // geometric error is 4px on an already-soft shadow edge.
    const glowW = Math.max(8, Math.round(glowWRaw / 8) * 8);
    const glowH = Math.max(8, Math.round(glowHRaw / 8) * 8);

    const versionKey = `${(pos.x * 10) | 0},${(pos.y * 10) | 0},${glowW | 0},${glowH | 0},${canvasW | 0},${canvasH | 0},${gc.shape},${gc.direction || 0},${this._wallConfigVersion || 0}`;
    const cached = this._wallMaskPerEntity[entityId];
    if (cached && cached.versionKey === versionKey) {
      // Reuse previous mask URL — skip all computation
      this._setWallMask(glowEl, cached.maskUrl);
      return;
    }

    // Compute glow reach in canvas % for filtering distant walls.
    // Use the larger of width/height as a conservative radius.
    const reach = Math.max(glowW, glowH) / 2;
    const reachPctX = reach / canvasW * 100;
    const reachPctY = reach / canvasH * 100;

    // Filter walls: skip segments entirely outside the glow's bounding box.
    // A wall outside the glow area can't cast a shadow visible in the glow.
    const relevantWalls = [];
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      // Cohen–Sutherland style rejection: both endpoints on the same
      // side of the bounding box → wall is entirely outside glow reach
      if (w.x1 < pos.x - reachPctX && w.x2 < pos.x - reachPctX) continue;
      if (w.x1 > pos.x + reachPctX && w.x2 > pos.x + reachPctX) continue;
      if (w.y1 < pos.y - reachPctY && w.y2 < pos.y - reachPctY) continue;
      if (w.y1 > pos.y + reachPctY && w.y2 > pos.y + reachPctY) continue;
      relevantWalls.push(w);
    }

    if (relevantWalls.length === 0) {
      // No walls near this light — no mask needed
      this._wallMaskPerEntity[entityId] = { versionKey, maskUrl: null };
      return;
    }

    // Determine where the light is in the glow element's local space.
    // Centered shapes (round, oval, custom): light is at center (50%, 50%)
    // Directional shapes (cone, beam, bar, etc.): light is at top-center (50%, 0%)
    const isCentered = gc.shape === 'round' || gc.shape === 'oval' || gc.shape === 'custom';
    const maskSize = 256;
    const lightMaskX = maskSize / 2;
    const lightMaskY = isCentered ? maskSize / 2 : 0;

    // Convert only the relevant wall segments to mask pixel coordinates.
    // Pass glow rotation so walls are counter-rotated into the glow's local space.
    const wallSegments = this._convertWallsToMaskCoords(
      relevantWalls, pos.x, pos.y, glowW, glowH, canvasW, canvasH, maskSize, lightMaskX, lightMaskY, gc.direction || 0
    );

    // Generate (or retrieve cached) wall shadow mask
    const maskUrl = this._getWallShadowMaskUrl(wallSegments, lightMaskX, lightMaskY, maskSize, gc.shape);

    // Cache for this entity so subsequent state updates skip all the above
    this._wallMaskPerEntity[entityId] = { versionKey, maskUrl };
    this._setWallMask(glowEl, maskUrl);
  }

  /**
   * Apply a wall mask URL to a glow element, combining with any existing
   * shape mask (from edge_softness or custom shape).
   */
  _setWallMask(glowEl, maskUrl) {
    if (!maskUrl) return;

    const existingMask = glowEl.style.maskImage || glowEl.style.webkitMaskImage || '';
    const wallMask = `url(${maskUrl})`;

    if (existingMask && existingMask !== 'none' && existingMask !== '') {
      // Combine existing mask with wall mask
      const combined = `${existingMask}, ${wallMask}`;
      glowEl.style.maskImage = combined;
      glowEl.style.webkitMaskImage = combined;
      glowEl.style.maskSize = '100% 100%, 100% 100%';
      glowEl.style.webkitMaskSize = '100% 100%, 100% 100%';
      glowEl.style.maskComposite = 'intersect';
      glowEl.style.webkitMaskComposite = 'source-in';
    } else {
      // Wall mask only
      glowEl.style.maskImage = wallMask;
      glowEl.style.webkitMaskImage = wallMask;
      glowEl.style.maskSize = '100% 100%';
      glowEl.style.webkitMaskSize = '100% 100%';
      glowEl.style.maskComposite = '';
      glowEl.style.webkitMaskComposite = '';
    }
  }

  /** Update glows for all light elements. Called from updateLights(). */

  static sharedFalloff(t,gc) {
    if(t<0||t>=1)return 0;
    if(gc.gradient_stops?.length>=2){
      const stops=gc.gradient_stops,v=t*100;
      if(v<=stops[0][0])return stops[0][1];
      for(let i=1;i<stops.length;i++)if(v<=stops[i][0]){
        const a=stops[i-1],b=stops[i],f=(v-a[0])/Math.max(.00001,b[0]-a[0]);
        return a[1]+(b[1]-a[1])*f;
      }
      return stops.at(-1)[1];
    }
    const x=1-t;
    if(gc.falloff==='uniform')return 1;
    if(gc.falloff==='linear')return x;
    if(gc.falloff==='sharp')return x>.15?1:0;
    if(gc.falloff==='exponential')return x*x*x;
    return x*x*(3-2*x);
  }

  _sharedGlowWeight(dx,dy,gc,length,cos,sin) {
    const x=dx*cos+dy*sin,y=-dx*sin+dy*cos,w=Math.max(1,gc.width/2);
    let t;
    if(gc.shape==='round')t=Math.hypot(dx,dy)/w;
    else if(gc.shape==='oval')t=Math.hypot(x/w,y/Math.max(1,length/2));
    else if(gc.shape==='custom'){
      const angle=(Math.atan2(x,y)*180/Math.PI+360)%360;
      const r=gc.custom_shape?.length>=3?this._interpolateCustomRadius(gc.custom_shape,angle):1;
      t=Math.hypot(x,y)/(w*Math.max(.001,r));
    }else{
      if(y<0||y>length)return 0;
      const spread=gc.shape==='beam'?Math.min(gc.spread,1.15):gc.shape==='spotlight'?Math.max(gc.spread,2):gc.spread;
      const start=gc.shape==='semicone'?(gc.start_width||.35):gc.start_width||0;
      const near=gc.shape==='bar'?1:Math.min(1,1/Math.max(1,spread)+start*(1-1/Math.max(1,spread)));
      const half=w*(near+(1-near)*y/length);
      if(Math.abs(x)>half)return 0;
      t=gc.shape==='bar'?y/length:Math.hypot(x/w,y/length);
      const edge=gc.edge_softness>0?Math.min(1,(1-Math.abs(x)/half)/Math.max(.01,gc.edge_softness)):1;
      return SpatialLightColorCard.sharedFalloff(t,gc)*edge;
    }
    return SpatialLightColorCard.sharedFalloff(t,gc);
  }


  // Each wall casts the wedge between its endpoint rays, beyond its line.
  // Intersect those half-planes with each raster row to mark a single span.
  // This avoids testing every pixel against every wall; the exact ray
  // predicate is retained for span endpoints (including grazing rays).
  static sharedWallOcclusion(px,py,cols,rows,cw,ch,walls) {
    const stride=cols+1,diff=new Int32Array(stride*rows),sx=cw/cols,sy=ch/rows;
    const ray=SpatialLightColorCard.prototype._isRayBlockedBySegment;
    for(const w of walls){
      let ax=w.x1-px,ay=w.y1-py,bx=w.x2-px,by=w.y2-py;
      let cross=ax*by-ay*bx;
      if(Math.abs(cross)<1e-10)continue;
      if(cross<0){[ax,bx]=[bx,ax];[ay,by]=[by,ay];cross=-cross;}
      const dx=bx-ax,dy=by-ay;
      for(let row=0;row<rows;row++){
        const y=(row+.5)*sy-py;
        let lo=-Infinity,hi=Infinity,valid=true;
        const bound=(a,b,strict=false)=>{
          if(!valid)return;
          if(Math.abs(a)<1e-12){if(strict?!(0>b):0<b-1e-10)valid=false;return;}
          const x=b/a;
          if(a>0)lo=Math.max(lo,x);else hi=Math.min(hi,x);
        };
        bound(-ay,-ax*y);bound(by,bx*y);
        // Match the original ray test's 0.005<t<0.995 interval.
        bound(dy,cross/.995+dx*y,true);
        bound(-dy,-cross/.005-dx*y,true);
        if(!valid||lo>hi)continue;
        let l=Math.max(0,Math.ceil((lo+px)/sx-.5-1e-9)),r=Math.min(cols-1,Math.floor((hi+px)/sx-.5+1e-9));
        if(l>r)continue;
        const blocked=i=>ray(px,py,(i+.5)*sx,(row+.5)*sy,w.x1,w.y1,w.x2,w.y2);
        while(l<=r&&!blocked(l))l++;
        while(r>=l&&!blocked(r))r--;
        if(l<=r){diff[row*stride+l]++;diff[row*stride+r+1]--;}
      }
    }
    const result=new Uint8Array(cols*rows);
    for(let y=0;y<rows;y++){let n=0;for(let x=0;x<cols;x++){n+=diff[y*stride+x];result[y*cols+x]=n>0?1:0;}}
    return result;
  }

  _sharedMask(id,px,py,gc,length,cols,rows,cw,ch,walls) {
    this._sharedFieldMasks ||= new Map();
    const key=JSON.stringify([id,px,py,gc.shape,gc.width,length,gc.direction,gc.spread,gc.start_width,gc.edge_softness,gc.falloff,gc.gradient_stops,gc.custom_shape,cols,rows,cw,ch,this._wallConfigVersion]);
    const slot=JSON.stringify([id,cols,rows]);
    const prior=this._sharedFieldMasks.get(slot);
    if(prior?.key===key){
      // Refresh recency so a seldom-used mask cannot evict active fixtures.
      this._sharedFieldMasks.delete(slot);this._sharedFieldMasks.set(slot,prior);
      return prior.mask;
    }
    const reach=Math.max(gc.width*1.5,length*1.5,1),sx=cw/cols,sy=ch/rows;
    const relevant=walls.map(w=>({x1:w.x1*cw/100,y1:w.y1*ch/100,x2:w.x2*cw/100,y2:w.y2*ch/100})).filter(w=>
      !(Math.max(w.x1,w.x2)<px-reach||Math.min(w.x1,w.x2)>px+reach||Math.max(w.y1,w.y2)<py-reach||Math.min(w.y1,w.y2)>py+reach));
    const occlusion=relevant.length?SpatialLightColorCard.sharedWallOcclusion(px,py,cols,rows,cw,ch,relevant):null;
    const minX=Math.max(0,Math.floor((px-reach)/sx)),maxX=Math.min(cols-1,Math.ceil((px+reach)/sx));
    const minY=Math.max(0,Math.floor((py-reach)/sy)),maxY=Math.min(rows-1,Math.ceil((py+reach)/sy));
    const angle=gc.direction*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle);
    const sorted={...gc,gradient_stops:gc.gradient_stops?.slice().sort((a,b)=>a[0]-b[0]),custom_shape:gc.custom_shape?.slice().sort((a,b)=>a[0]-b[0])};
    // Store only the illuminated bounding rectangle, not a full-plan
    // Float32 raster per fixture. The weights and occlusion are unchanged.
    const stride=Math.max(0,maxX-minX+1),temp=new Float32Array(stride*Math.max(0,maxY-minY+1));
    let x0=cols,y0=rows,x1=-1,y1=-1;
    for(let y=minY;y<=maxY;y++)for(let x=minX;x<=maxX;x++){
      const cx=(x+.5)*sx,cy=(y+.5)*sy,weight=this._sharedGlowWeight(cx-px,cy-py,sorted,length,cos,sin);
      if(weight<=0||occlusion?.[y*cols+x])continue;
      temp[(y-minY)*stride+x-minX]=weight;
      x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
    }
    const width=Math.max(0,x1-x0+1),height=Math.max(0,y1-y0+1),data=new Float32Array(width*height);
    for(let y=0;y<height;y++){
      const start=(y+y0-minY)*stride+x0-minX;
      data.set(temp.subarray(start,start+width),y*width);
    }
    const mask={x:x0,y:y0,width,height,data,key};
    // Byte-bounded cache, rather than 128 full-screen rasters (which
    // could reach 200 MiB at 640px square). Keep more small masks.
    this._sharedFieldMasks.delete(slot);
    let bytes=0;for(const v of this._sharedFieldMasks.values())bytes+=v.mask.data.byteLength;
    const limit=32*1024*1024;
    while(this._sharedFieldMasks.size&&(this._sharedFieldMasks.size>=512||bytes+data.byteLength>limit)){
      const first=this._sharedFieldMasks.keys().next().value;
      bytes-=this._sharedFieldMasks.get(first).mask.data.byteLength;this._sharedFieldMasks.delete(first);
    }
    this._sharedFieldMasks.set(slot,{key,mask});
    return mask;
  }

  static linearLightChannel(v) {
    v=Math.max(0,Math.min(255,v))/255;
    return v<=.04045?v/12.92:Math.pow((v+.055)/1.055,2.4);
  }

  static encodeSharedChannel(v) {
    const t=1-Math.exp(-Math.max(0,v));return t<=.0031308?12.92*t:1.055*Math.pow(t,1/2.4)-.055;
  }

  static writeSharedFieldPixel(out,offset,r,g,b) {
    if(r===0&&g===0&&b===0){out[offset]=out[offset+1]=out[offset+2]=out[offset+3]=0;return;}
    const encode=SpatialLightColorCard.encodeSharedChannel;
    const red=encode(r),green=encode(g),blue=encode(b),alpha=Math.max(red,green,blue);
    if(alpha>0){
      out[offset]=Math.round(255*red/alpha);out[offset+1]=Math.round(255*green/alpha);
      out[offset+2]=Math.round(255*blue/alpha);out[offset+3]=Math.round(255*alpha);
    }else out[offset]=out[offset+1]=out[offset+2]=out[offset+3]=0;
  }

  static sharedFieldPixel(r,g,b) {
    const pixel=new Uint8ClampedArray(4);
    SpatialLightColorCard.writeSharedFieldPixel(pixel,0,r,g,b);
    return Array.from(pixel);
  }

  static accumulateSharedMask(sums,cols,mask,r,g,b) {
    const {x,y,width,height,data}=mask;
    for(let row=0;row<height;row++){
      let k=3*((y+row)*cols+x),i=row*width;
      for(let col=0;col<width;col++,k+=3,i++){
        const weight=data[i];
        if(weight>0){sums[k]+=r*weight;sums[k+1]+=g*weight;sums[k+2]+=b*weight;}
      }
    }
  }

  // Recompose only rows touched by changed lights, retaining canonical
  // accumulation order. Unlike repeated +/- deltas, this cannot drift.
  _composeSharedFrame(frame,buffers) {
    const {cols,rows,cw,ch,walls,sources,version}=frame;
    const geometryKey=JSON.stringify([cols,rows,cw,ch,version]);
    const full=!buffers||buffers.geometryKey!==geometryKey;
    if(full)buffers={geometryKey,cols,rows,sums:new Float32Array(cols*rows*3),pixels:new Uint8ClampedArray(cols*rows*4),entries:new Map()};
    const {sums,pixels}=buffers,prior=buffers.entries,next=new Map();
    const left=new Int32Array(rows).fill(cols),right=new Int32Array(rows).fill(-1);
    let minY=rows,maxY=-1,minX=cols,maxX=-1;
    const mark=b=>{
      if(!b?.width||!b.height)return;
      const l=b.x,r=b.x+b.width-1,t=b.y,end=b.y+b.height-1;
      minX=Math.min(minX,l);maxX=Math.max(maxX,r);minY=Math.min(minY,t);maxY=Math.max(maxY,end);
      for(let y=t;y<=end;y++){left[y]=Math.min(left[y],l);right[y]=Math.max(right[y],r);}
    };
    if(full)mark({x:0,y:0,width:cols,height:rows});
    const getMask=s=>this._sharedMask(s.id,s.px,s.py,s.gc,s.length,cols,rows,cw,ch,walls);
    for(const s of sources){
      const old=prior.get(s.id),key=JSON.stringify(s);
      if(old?.key===key){next.set(s.id,old);continue;}
      const m=getMask(s),bounds={x:m.x,y:m.y,width:m.width,height:m.height};
      mark(old?.bounds);mark(bounds);
      next.set(s.id,{key,bounds});
    }
    for(const [id,old] of prior)if(!next.has(id))mark(old.bounds);
    // If the caller actually changes accumulation order, all overlapping
    // pixels may round differently. Normal HA updates preserve this order.
    const oldOrder=[...prior.keys()].filter(id=>next.has(id)),newOrder=[...next.keys()].filter(id=>prior.has(id));
    if(oldOrder.some((id,i)=>id!==newOrder[i]))mark({x:0,y:0,width:cols,height:rows});
    buffers.entries=next;
    if(maxY<minY)return {buffers,dirty:null};
    for(let y=minY;y<=maxY;y++)if(right[y]>=left[y])sums.fill(0,3*(y*cols+left[y]),3*(y*cols+right[y]+1));
    // Do not retain masks separately from the byte-bounded cache.
    for(const s of sources){
      const b=next.get(s.id).bounds;
      if(!b.width||!b.height||b.y>maxY||b.y+b.height<=minY||b.x>maxX||b.x+b.width<=minX)continue;
      let intersects=false;
      for(let y=Math.max(b.y,minY);y<=Math.min(b.y+b.height-1,maxY);y++)if(left[y]<b.x+b.width&&right[y]>=b.x){intersects=true;break;}
      if(!intersects)continue;
      const {x,y,width,height,data}=getMask(s);
      const r=SpatialLightColorCard.linearLightChannel(s.rgb.r)*s.strength,g=SpatialLightColorCard.linearLightChannel(s.rgb.g)*s.strength,blue=SpatialLightColorCard.linearLightChannel(s.rgb.b)*s.strength;
      for(let row=Math.max(y,minY);row<=Math.min(y+height-1,maxY);row++){
        const l=Math.max(x,left[row]),end=Math.min(x+width-1,right[row]);
        let k=3*(row*cols+l),i=(row-y)*width+l-x;
        for(let col=l;col<=end;col++,k+=3,i++){const t=data[i];if(t>0){sums[k]+=r*t;sums[k+1]+=g*t;sums[k+2]+=blue*t;}}
      }
    }
    let pixelsUpdated=0;
    for(let y=minY;y<=maxY;y++)for(let x=left[y];x<=right[y];x++){
      const i=y*cols+x,k=i*3;
      SpatialLightColorCard.writeSharedFieldPixel(pixels,i*4,sums[k],sums[k+1],sums[k+2]);pixelsUpdated++;
    }
    return {buffers,dirty:{x:minX,y:minY,width:maxX-minX+1,height:maxY-minY+1,pixelsUpdated}};
  }

  _scheduleSharedLightField() {
    if(this._sharedFieldRaf!=null)return;
    this._sharedFieldRaf=requestAnimationFrame(()=>{
      this._sharedFieldRaf=null;
      this._drawSharedLightField();
    });
  }

  static sharedRasterResolution(configured,adaptive,active) {
    return adaptive&&active&&configured>=192?Math.max(96,Math.min(256,Math.round(configured*.65))):configured;
  }

  _sharedGestureActive() {
    return !!(this._colorWheelActive||this._largeWheelGesture||this._activeSliderGesture);
  }

  _sharedQualityResolution() {
    const target=this._config.shared_field_resolution||192,active=this._sharedGestureActive();
    const result=SpatialLightColorCard.sharedRasterResolution(target,this._config.shared_field_adaptive!==false,active);
    if(result!==target&&this._sharedQualityTimer==null){
      // A final full-resolution draw is guaranteed even if HA sends no
      // further state events after the pointer is released or cancelled.
      this._sharedQualityTimer=setTimeout(()=>{
        this._sharedQualityTimer=null;
        if(this.isConnected)this._scheduleSharedLightField();
      },180);
    }
    return result;
  }

  static sharedWorkerSource() {
    // Single source of truth: the worker runs the same tested mask solver
    // and compositor, without importing the HA custom element or DOM.
    const statics=['sharedFalloff','sharedWallOcclusion','linearLightChannel','encodeSharedChannel','writeSharedFieldPixel'];
    const methods=['_isRayBlockedBySegment','_interpolateCustomRadius','_sharedGlowWeight','_sharedMask','_composeSharedFrame'];
    return 'class SpatialLightColorCard {\n'+statics.map(name=>'static '+this[name].toString()).concat(methods.map(name=>this.prototype[name].toString())).join('\n')+'\n}\n'+
      'const core=new SpatialLightColorCard();let buffers=null;self.onmessage=e=>{const {seq,frame}=e.data;try{if(core._wallConfigVersion!==frame.version){core._sharedFieldMasks?.clear();core._wallConfigVersion=frame.version;}const result=core._composeSharedFrame(frame,buffers);buffers=result.buffers;const pixels=buffers.pixels.slice();self.postMessage({seq,pixels,cols:frame.cols,rows:frame.rows},[pixels.buffer]);}catch(err){self.postMessage({seq,error:String(err?.message||err)});}};';
  }

  _stopSharedWorker() {
    if(this._sharedWorkerTimeout!=null)clearTimeout(this._sharedWorkerTimeout);
    this._sharedWorkerTimeout=null;
    this._sharedWorkerRequestSurface=null;
    this._sharedWorker?.terminate();this._sharedWorker=null;
    this._sharedWorkerFlight=null;this._sharedWorkerPending=null;this._sharedWorkerRequestKey=null;
  }

  _failSharedWorker(error) {
    this._stopSharedWorker();this._sharedWorkerFailed=true;
    this._sharedFieldLastKey=null;
    console.warn('[spatial-light-card] Shared worker unavailable; using CPU:',error);
    if(this.isConnected)this._scheduleSharedLightField();
  }

  _startSharedWorker() {
    if(this._sharedWorker)return true;
    if(this._sharedWorkerFailed)return false;
    let url;
    try{
      url=URL.createObjectURL(new Blob([SpatialLightColorCard.sharedWorkerSource()],{type:'application/javascript'}));
      const worker=new Worker(url);this._sharedWorker=worker;
      worker.onerror=e=>{if(this._sharedWorker!==worker)return;e.preventDefault();this._failSharedWorker(e.message||'worker error');};
      worker.onmessageerror=()=>{if(this._sharedWorker===worker)this._failSharedWorker('worker message error');};
      worker.onmessage=e=>{
        if(this._sharedWorker!==worker)return;
        const result=e.data,job=this._sharedWorkerFlight;
        if(!job||result.seq!==job.seq)return;
        clearTimeout(this._sharedWorkerTimeout);this._sharedWorkerTimeout=null;this._sharedWorkerFlight=null;
        if(result.error){this._failSharedWorker(result.error);return;}
        if(job.surface.isConnected&&this.isConnected){
          try{
            const {surface}=job,{cols,rows,pixels}=result;
            if(surface.width===cols&&surface.height===rows)this._crossfadeSharedField(surface);
            if(surface.width!==cols)surface.width=cols;
            if(surface.height!==rows)surface.height=rows;
            surface.getContext('2d').putImageData(new ImageData(pixels,cols,rows),0,0);
            this._sharedFieldSurface=surface;this._sharedFieldLastKey=job.key;
            this._sharedFieldActiveBackend='worker';
          }catch(err){this._failSharedWorker(err);return;}
        }
        const pending=this._sharedWorkerPending;this._sharedWorkerPending=null;
        if(pending)this._sendSharedWorker(pending);
      };
      return true;
    }catch(err){this._failSharedWorker(err);return false;}
    finally{if(url)URL.revokeObjectURL(url);}
  }

  _sendSharedWorker(job) {
    const worker=this._sharedWorker;if(!worker)return;
    job.seq=(this._sharedWorkerSeq||0)+1;this._sharedWorkerSeq=job.seq;
    this._sharedWorkerFlight=job;
    try{
      worker.postMessage({seq:job.seq,frame:job.frame});
      this._sharedWorkerTimeout=setTimeout(()=>{if(this._sharedWorkerFlight===job)this._failSharedWorker('render timed out');},10000);
    }catch(err){this._failSharedWorker(err);}
  }

  _queueSharedWorker(frame,surface,key) {
    if(!this._startSharedWorker())return false;
    if(this._sharedWorkerRequestKey===key&&this._sharedWorkerRequestSurface===surface)return true;
    this._sharedWorkerRequestKey=key;this._sharedWorkerRequestSurface=surface;
    const job={frame,surface,key};
    // At most one in-flight and one latest pending frame. Never build an
    // unbounded queue while dragging on a slower phone.
    if(this._sharedWorkerFlight)this._sharedWorkerPending=job;
    else this._sendSharedWorker(job);
    return true;
  }

  // WebGL uses the exact same CPU-generated visibility masks, uploaded
  // once per geometry variant. Float blending and tone mapping run on
  // the GPU. A separate overlay canvas leaves the 2D fallback intact.
  _createSharedGPU(surface) {
    const canvas=document.createElement('canvas');
    canvas.className='shared-light-field shared-light-field-gpu';canvas.hidden=true;
    canvas.setAttribute('aria-hidden','true');surface.after(canvas);
    const gpu={surface,canvas,gl:null,textures:new Map(),bytes:0,programs:[],cols:0,rows:0};
    this._sharedGPU=gpu;
    const gl=canvas.getContext('webgl2',{alpha:true,antialias:false,premultipliedAlpha:false,depth:false,stencil:false,preserveDrawingBuffer:true});
    if(!gl)throw Error('WebGL 2 is unavailable');
    gpu.gl=gl;
    if(!gl.getExtension('EXT_color_buffer_float')||!gl.getExtension('EXT_float_blend'))throw Error('Floating-point rendering/blending is unavailable');
    gl.disable(gl.DITHER);
    const shader=(kind,source)=>{
      const sh=gl.createShader(kind);gl.shaderSource(sh,source);gl.compileShader(sh);
      if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS)){const error=gl.getShaderInfoLog(sh);gl.deleteShader(sh);throw Error(error||'Shader compilation failed');}
      return sh;
    };
    const program=(vs,fs,names)=>{
      let v,f,p;
      try{
        v=shader(gl.VERTEX_SHADER,vs);f=shader(gl.FRAGMENT_SHADER,fs);p=gl.createProgram();
        gl.attachShader(p,v);gl.attachShader(p,f);gl.linkProgram(p);
        if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p)||'Shader linking failed');
        const uniforms=Object.fromEntries(names.map(name=>[name,gl.getUniformLocation(p,name)]));
        gpu.programs.push(p);return {p,uniforms};
      }catch(err){if(p)gl.deleteProgram(p);throw err;}
      finally{if(v)gl.deleteShader(v);if(f)gl.deleteShader(f);}
    };
    const vertex=`#version 300 es
      precision highp float;
      uniform vec4 uRect;
      uniform vec2 uSize;
      out vec2 vUV;
      void main(){
        vUV=vec2(float(gl_VertexID&1),float((gl_VertexID>>1)&1));
        vec2 p=uRect.xy+vUV*uRect.zw;
        gl_Position=vec4(p.x/uSize.x*2.0-1.0,1.0-p.y/uSize.y*2.0,0.0,1.0);
      }`;
    const blend=`#version 300 es
      precision highp float;
      uniform highp sampler2D uMask;
      uniform vec3 uColor;
      in vec2 vUV;
      out vec4 outColor;
      void main(){outColor=vec4(uColor*texture(uMask,vUV).r,0.0);}`;
    const tone=`#version 300 es
      precision highp float;
      uniform highp sampler2D uMask;
      out vec4 outColor;
      float encodeChannel(float v){
        float t=1.0-exp(-max(0.0,v));
        return t<=0.0031308?12.92*t:1.055*pow(t,1.0/2.4)-0.055;
      }
      void main(){
        vec3 s=texelFetch(uMask,ivec2(gl_FragCoord.xy),0).rgb;
        vec3 c=vec3(encodeChannel(s.r),encodeChannel(s.g),encodeChannel(s.b));
        float a=max(c.r,max(c.g,c.b));
        outColor=a>0.0?vec4(c/a,a):vec4(0.0);
      }`;
    gpu.blend=program(vertex,blend,['uRect','uSize','uMask','uColor']);
    gpu.tone=program(vertex,tone,['uRect','uSize','uMask']);
    gpu.vao=gl.createVertexArray();gl.bindVertexArray(gpu.vao);
    gpu.target=gl.createTexture();gpu.framebuffer=gl.createFramebuffer();
    gpu.onLost=e=>{
      e.preventDefault();
      if(this._sharedGPU===gpu)this._failSharedGPU('WebGL context lost');
    };
    canvas.addEventListener('webglcontextlost',gpu.onLost);
    return gpu;
  }

  _destroySharedGPU() {
    const gpu=this._sharedGPU;if(!gpu)return;
    this._sharedGPU=null;
    const {gl,canvas,surface}=gpu;
    if(gpu.onLost)canvas.removeEventListener('webglcontextlost',gpu.onLost);
    if(gl){
      try{
        for(const entry of gpu.textures.values())gl.deleteTexture(entry.texture);
        for(const p of gpu.programs)gl.deleteProgram(p);
        if(gpu.target)gl.deleteTexture(gpu.target);
        if(gpu.framebuffer)gl.deleteFramebuffer(gpu.framebuffer);
        if(gpu.vao)gl.deleteVertexArray(gpu.vao);
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      }catch(_){}
    }
    gpu.textures.clear();canvas.remove();surface.hidden=false;
  }

  _failSharedGPU(error) {
    this._destroySharedGPU();this._sharedGPUFailed=true;this._sharedFieldLastKey=null;
    console.warn('[spatial-light-card] Shared WebGL unavailable; using CPU:',error);
    if(this.isConnected)this._scheduleSharedLightField();
  }

  _sharedGPUTexture(gpu,mask) {
    const {gl,textures}=gpu;
    const found=textures.get(mask.key);
    if(found){textures.delete(mask.key);textures.set(mask.key,found);return found.texture;}
    const bytes=mask.data.byteLength;
    while(textures.size&&(textures.size>=512||gpu.bytes+bytes>32*1024*1024)){
      const key=textures.keys().next().value,old=textures.get(key);
      gl.deleteTexture(old.texture);gpu.bytes-=old.bytes;textures.delete(key);
    }
    const texture=gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D,texture);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.R32F,mask.width,mask.height,0,gl.RED,gl.FLOAT,mask.data);
    if(gl.getError()!==gl.NO_ERROR){gl.deleteTexture(texture);throw Error('Mask texture allocation failed');}
    textures.set(mask.key,{texture,bytes});gpu.bytes+=bytes;
    return texture;
  }

  _drawSharedGPU(frame,surface,key) {
    try{
      if(this._sharedGPU?.surface!==surface)this._destroySharedGPU();
      const gpu=this._sharedGPU||this._createSharedGPU(surface),{gl,canvas}=gpu;
      if(gl.isContextLost())throw Error('WebGL context lost');
      const {cols,rows,cw,ch,walls,sources}=frame;
      gl.activeTexture(gl.TEXTURE0);gl.bindVertexArray(gpu.vao);
      if(gpu.cols!==cols||gpu.rows!==rows){
        canvas.width=cols;canvas.height=rows;gpu.cols=cols;gpu.rows=rows;
        gl.bindTexture(gl.TEXTURE_2D,gpu.target);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,cols,rows,0,gl.RGBA,gl.FLOAT,null);
        gl.bindFramebuffer(gl.FRAMEBUFFER,gpu.framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,gpu.target,0);
        if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('Float framebuffer is incomplete');
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER,gpu.framebuffer);gl.viewport(0,0,cols,rows);
      gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);gl.blendEquation(gl.FUNC_ADD);gl.blendFunc(gl.ONE,gl.ONE);
      const blend=gpu.blend;gl.useProgram(blend.p);gl.uniform2f(blend.uniforms.uSize,cols,rows);gl.uniform1i(blend.uniforms.uMask,0);
      for(const s of sources){
        const m=this._sharedMask(s.id,s.px,s.py,s.gc,s.length,cols,rows,cw,ch,walls);
        if(!m.width||!m.height)continue;
        gl.bindTexture(gl.TEXTURE_2D,this._sharedGPUTexture(gpu,m));
        gl.uniform4f(blend.uniforms.uRect,m.x,m.y,m.width,m.height);
        gl.uniform3f(blend.uniforms.uColor,SpatialLightColorCard.linearLightChannel(s.rgb.r)*s.strength,SpatialLightColorCard.linearLightChannel(s.rgb.g)*s.strength,SpatialLightColorCard.linearLightChannel(s.rgb.b)*s.strength);
        gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
      }
      gl.disable(gl.BLEND);gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      const tone=gpu.tone;gl.useProgram(tone.p);gl.bindTexture(gl.TEXTURE_2D,gpu.target);
      gl.uniform4f(tone.uniforms.uRect,0,0,cols,rows);gl.uniform2f(tone.uniforms.uSize,cols,rows);gl.uniform1i(tone.uniforms.uMask,0);
      gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
      if(gl.getError()!==gl.NO_ERROR)throw Error('WebGL drawing failed');
      canvas.hidden=false;surface.hidden=true;
      this._sharedFieldSurface=surface;this._sharedFieldLastKey=key;this._sharedFieldActiveBackend='webgl';
      return true;
    }catch(err){this._failSharedGPU(err);return false;}
  }

  _disposeSharedBackend() {
    this._stopSharedWorker();
    this._destroySharedGPU();
    if(this._sharedQualityTimer!=null)clearTimeout(this._sharedQualityTimer);
    this._sharedQualityTimer=null;
    this._sharedFieldLastKey=null;this._sharedFieldSurface=null;this._sharedFieldActiveBackend=null;
  }

  /**
   * Called just before a new frame is painted on the light field: the frame
   * being shown is kept on a second canvas and dissolved into the new one, so
   * a scene, a preset or a door changes the light instead of snapping it.
   * A drag (wheel, slider) is not faded: there the field must follow the
   * pointer. Restarting mid-fade starts from what is visible at that moment.
   */
  _crossfadeSharedField(surface) {
    const FADE_MS=240;
    if(this._config.shared_field_crossfade===false||this._sharedGestureActive()||(this._gesturePreview&&!this._gesturePreview.committed))return;
    if(typeof surface.animate!=='function'||!surface.width||!surface.height)return;
    if(typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    let ghost=surface._ghost;
    if(!ghost||!ghost.isConnected){
      ghost=document.createElement('canvas');
      // Same class as the field, so custom CSS for it (blur, blend mode) applies to both.
      ghost.className='shared-light-field shared-light-ghost';ghost.setAttribute('aria-hidden','true');
      surface.after(ghost);surface._ghost=ghost;
    }
    // What is visible now: the field at its opacity under the previous ghost at its own.
    const fading=!!surface._fade&&surface._fade.playState==='running';
    const fieldOpacity=fading?Number(getComputedStyle(surface).opacity):1,ghostOpacity=fading?Number(getComputedStyle(ghost).opacity):0;
    const scratch=this._sharedFieldScratch||(this._sharedFieldScratch=document.createElement('canvas'));
    scratch.width=surface.width;scratch.height=surface.height;
    const ctx=scratch.getContext('2d');
    ctx.globalAlpha=fieldOpacity;ctx.drawImage(surface,0,0);
    if(ghostOpacity>0&&ghost.width===surface.width&&ghost.height===surface.height){ctx.globalAlpha=ghostOpacity;ctx.drawImage(ghost,0,0);}
    ghost.width=surface.width;ghost.height=surface.height;
    ghost.getContext('2d').drawImage(scratch,0,0);
    surface._fade?.cancel();ghost._fade?.cancel();
    const timing={duration:FADE_MS,easing:'ease-in-out',fill:'both'};
    ghost.hidden=false;
    ghost._fade=ghost.animate([{opacity:1},{opacity:0}],timing);
    surface._fade=surface.animate([{opacity:0},{opacity:1}],timing);
    const fade=surface._fade;
    fade.finished.then(()=>{if(surface._fade===fade){ghost.hidden=true;surface._fade.cancel();ghost._fade.cancel();surface._fade=null;}},()=>{});
  }

  _drawSharedLightField() {
    if(this._config.glow_renderer!=='shared')return;
    const surface=this.shadowRoot?.querySelector('.shared-light-field'),canvas=this._els.canvas;
    if(!surface||!canvas)return;
    const cw=canvas.clientWidth,ch=canvas.clientHeight;
    if(!cw||!ch)return;
    // Bound raster work independently of the device's pixel ratio.
    const scale=Math.min(1,this._sharedQualityResolution()/Math.max(cw,ch)),cols=Math.max(1,Math.round(cw*scale)),rows=Math.max(1,Math.round(ch*scale));
    const sources=[];
    for(const id of this._config.entities){
      if(!id.startsWith('light.'))continue;
      const st=this._visualState(id),gc=this._getGlowConfig(id,cw),pos=this._config.positions[id];
      if(st?.state!=='on'||!gc.enabled||!pos)continue;
      const ratio=Number.isFinite(st.attributes?.brightness)?Math.max(0,Math.min(1,st.attributes.brightness/255)):1;
      const rgb=this._parseColorToRGB(gc.color)||this._parseColorToRGB(this._resolveEntityColor(id,true,st.attributes))||{r:255,g:169,b:90};
      // Quantize brightness-dependent geometry; color/strength changes
      // reuse the geometric masks. This is illustrative, not photometry.
      const length=Math.max(8,Math.round(gc.length*(gc.scale_with_brightness?Math.max(.1,ratio):1)/8)*8);
      const strength=gc.intensity*(gc.scale_with_brightness?ratio:1);
      if(strength>0)sources.push({id,gc,px:pos.x*cw/100+gc.offset_x,py:pos.y*ch/100+gc.offset_y,rgb,length,strength});
    }
    const frame={cols,rows,cw,ch,version:this._wallConfigVersion,walls:this._getEffectiveGlowWalls(),sources};
    const key=JSON.stringify([cols,rows,cw,ch,frame.version,sources]);
    const mode=this._config.shared_field_backend||'cpu';
    if(mode==='webgl'&&!this._sharedGPUFailed){
      if(key===this._sharedFieldLastKey&&this._sharedFieldSurface===surface&&this._sharedFieldActiveBackend==='webgl')return;
      if(this._drawSharedGPU(frame,surface,key))return;
    }
    if(this._sharedGPU)this._destroySharedGPU();
    surface.hidden=false;
    const workerWanted=mode==='worker'||(mode==='auto'&&(sources.length>=40||(this._config.shared_field_resolution||192)>=256));
    if(workerWanted&&!this._sharedWorkerFailed&&this._queueSharedWorker(frame,surface,key))return;
    if(this._sharedWorker)this._stopSharedWorker();
    if(key===this._sharedFieldLastKey&&this._sharedFieldSurface===surface&&this._sharedFieldActiveBackend==='cpu')return;
    const ctx=surface.getContext('2d');
    if(!ctx)return;
    const fresh=this._sharedFieldActiveBackend!=='cpu'||this._sharedFieldSurface!==surface||surface.width!==cols||surface.height!==rows;
    if(!fresh)this._crossfadeSharedField(surface);
    if(surface.width!==cols)surface.width=cols;
    if(surface.height!==rows)surface.height=rows;
    const result=this._composeSharedFrame(frame,this._sharedFieldBuffers);
    this._sharedFieldBuffers=result.buffers;
    const image=new ImageData(result.buffers.pixels,cols,rows);
    if(fresh)ctx.putImageData(image,0,0);
    else if(result.dirty){const d=result.dirty;ctx.putImageData(image,0,0,d.x,d.y,d.width,d.height);}
    this._sharedFieldSurface=surface;this._sharedFieldLastKey=key;this._sharedFieldActiveBackend='cpu';
  }

  _updateAllGlows() {
    const shared=this._config.glow_renderer==='shared';
    if(shared)this._scheduleSharedLightField();
    // Glow works in all modes — check if any glow is enabled
    const hasGlobalGlow = this._config.glow.enabled;
    const hasOverrides = Object.keys(this._config.glow_overrides).length > 0;
    if (!hasGlobalGlow && !hasOverrides) return;

    // Pre-compute canvas rect once per frame (avoid reflow per-light)
    const walls = this._getEffectiveGlowWalls();
    let canvasRect = null;
    if (walls && walls.length > 0) {
      const canvas = this._els.canvas;
      if (canvas) {
        canvasRect = canvas.getBoundingClientRect();
        if (canvasRect.width <= 0 || canvasRect.height <= 0) canvasRect = null;
      }
    }

    const lights = this.shadowRoot.querySelectorAll('.light');
    lights.forEach(lightEl => {
      const id = lightEl.dataset.entity;
      if(shared&&id.startsWith('light.'))return;
      const st = this._visualState(id);
      if (!st) return;
      // Only update if this entity actually has glow enabled
      const gc = this._getGlowConfig(id);
      if (!gc.enabled) return;
      this._updateGlow(lightEl, id, st, canvasRect);
    });
  }

  /** ---------- Light updates ---------- */
  /**
   * `only` (a Set of entity ids) repaints just those lights and the glow:
   * the per-frame path of a gesture preview. It leaves a queued full update
   * in place and skips the controls, presets and labels.
   */
  updateLights(stateOnly=false, only=null) {
    if (!only) this._cancelHassVisualUpdate();
    const display = this._displaySelection();
    if (!this._hass) return;
    if (!only) this._syncDynamicDoors();
    const lights = this.shadowRoot.querySelectorAll('.light');
    lights.forEach(light => {
      const id = light.dataset.entity;
      if (only && !only.has(id)) return;
      // Colour and on/off follow the gesture preview when there is one;
      // availability and the accessible name stay with the reported state.
      const reported = this._hass.states[id];
      const st = this._visualState(id);
      if (!st || !reported) return;

      const [domain] = id.split('.');
      const isOn = st.state === 'on';
      const isScene = domain === 'scene';

      const color = this._resolveEntityColor(id, isOn, st.attributes);

      // Determine if this light is in icon-only mode
      const isIconOnly = this._config.icon_only_overrides[id] !== undefined
        ? this._config.icon_only_overrides[id]
        : this._config.icon_only_mode;
      const isMinimalUI = !!this._config.minimal_ui;

      if (isIconOnly || isMinimalUI) {
        // For icon-only or minimal-ui mode, use CSS variable for color
        light.style.background = 'transparent';
        if (color !== 'transparent') {
          light.style.setProperty('--light-color', color);
        } else {
          light.style.removeProperty('--light-color');
        }
      } else {
        // Standard mode: set background directly
        light.style.removeProperty('--light-color');
        if (color !== 'transparent') {
          light.style.background = color;
          light.style.setProperty('--light-bg', color);
        } else {
          light.style.background = ''; // Fallback to CSS
          light.style.removeProperty('--light-bg');
        }
      }
      light.classList.toggle('is-group', this._isGroupShaped(id));

      // Set the halo's box-shadow inline with a literal color value.
      // Box-shadow renders without a filter region (unlike filter:blur),
      // so it isn't clipped to a rectangular compositor-layer bounding
      // box on iOS. Combined with removing will-change from .light
      // (which was forcing a permanent layer with rectangular bounds
      // around each light), the colored glow now paints naturally and
      // updates without the stale-cache rectangles.
      const isLit = (isOn || isScene) && color !== 'transparent';
      const haloEl = light.querySelector('.light-halo');
      if (haloEl) {
        if (isLit) {
          // Two-layer box-shadow: a denser inner core + a wider soft
          // outer halo for a richer glow than a single shadow gives.
          // Box-shadow paints without a filter region, so neither layer
          // creates a clipping rectangle on iOS. Scale with the light's
          // configured size so larger lights get a proportionally
          // larger glow.
          const lightSize = this._config.size_overrides[id] || this._config.light_size;
          const scale = lightSize / 56;
          const ib = Math.round(12 * scale);
          const is = Math.round(4 * scale);
          const ob = Math.round(36 * scale);
          const os = Math.round(8 * scale);
          haloEl.style.boxShadow = `0 0 ${ib}px ${is}px ${color}, 0 0 ${ob}px ${os}px ${color}`;
          haloEl.style.opacity = '1';
        } else {
          haloEl.style.removeProperty('box-shadow');
          haloEl.style.removeProperty('opacity');
        }
      }

      if ((isIconOnly || isMinimalUI) && isLit) {
        light.style.setProperty('--light-shadow-baked', `0 0 8px ${color}`);
        light.style.setProperty('--light-border-baked', color);
      } else {
        light.style.removeProperty('--light-shadow-baked');
        light.style.removeProperty('--light-border-baked');
      }
      const iconEl = light.querySelector('.light-icon-mdi');
      if (iconEl && iconEl.style.filter) iconEl.style.removeProperty('filter');

      light.classList.toggle('off', !isOn && !isScene);
      light.classList.toggle('on', isOn || isScene);

      // H10: keep the unavailable class + badge in sync without a full
      // re-render. The badge is added/removed lazily — most lights stay
      // available, so we avoid touching DOM when nothing changes.
      const isUnavailable = reported.state === 'unavailable' || reported.state === 'unknown';
      const wasUnavailable = light.classList.contains('unavailable');
      // Keep the accessible name's power/brightness state current (compare
      // first — most updates change nothing and skip the attribute write).
      const ariaLabel = this._buildLightAriaLabel(id, reported);
      if (light.getAttribute('aria-label') !== ariaLabel) {
        light.setAttribute('aria-label', ariaLabel);
      }
      if (isUnavailable !== wasUnavailable) {
        light.classList.toggle('unavailable', isUnavailable);
        light.setAttribute('aria-disabled', isUnavailable ? 'true' : 'false');
        let badge = light.querySelector(':scope > .light-status-badge');
        if (isUnavailable && !badge) {
          badge = document.createElement('div');
          badge.className = 'light-status-badge';
          badge.setAttribute('aria-hidden', 'true');
          badge.title = 'Unavailable';
          badge.textContent = '?';
          light.appendChild(badge);
        } else if (!isUnavailable && badge) {
          badge.remove();
        }
      }

      // Ensure selected styling matches current selection set. Members of a
      // selected group display as selected too ("via group"); the group gets
      // its own highlight. aria-pressed reflects the explicit selection only.
      const selected = this._selectedLights.has(id);
      light.classList.toggle('selected', selected || display.viaGroup.has(id));
      light.classList.toggle('via-group', !selected && display.viaGroup.has(id));
      light.classList.toggle('group-selected', selected && display.groups.has(id));
      // aria-pressed encodes selection; without this sync it goes stale
      // after the first selection change (it was only set at render time).
      const pressed = String(selected);
      if (light.getAttribute('aria-pressed') !== pressed) {
        light.setAttribute('aria-pressed', pressed);
      }
    });

    if (only) { this._updateAllGlows(); return; }

    // Toggle has-selection class on canvas for unselected dimming
    if (this._els.canvas) {
      this._els.canvas.classList.toggle('has-selection', this._selectedLights.size > 0);
    }

    // Update controls to reflect averaged state
    const shouldShowControls = this._config.always_show_controls || this._selectedLights.size > 0 || this._config.default_entity;
    if (shouldShowControls) {
      const controlContext = this._getControlContext();
      this._updateControlValues(controlContext);
    }
    // Show/hide floating controls if used
    this._syncFloatingControls();
    // Show/hide below controls if used
    if (this._els.controlsBelow) {
      const scenesOnly = this._scenesOnly();
      this._els.controlsBelow.classList.toggle('visible', !!shouldShowControls || scenesOnly);
      this._els.controlsBelow.classList.toggle('scenes-only', scenesOnly);
    }
    if ((this._config.always_show_controls || this._selectedLights.size > 0 || this._config.default_entity) && this._els.colorWheel) {
      this._requestColorWheelDraw();
    }
    this._refreshColorPresets();
    this._refreshGroupPresets();
    this._refreshEntityIcons();
    this._updateCanvasElements();
    this._updateAllGlows();
    // Reposition labels synchronously so they don't flash in the wrong
    // position for 1 frame before the rAF callback would run.
    // updateLights() only toggles classes/styles on existing DOM, so layout
    // is already current and offsetWidth measurements are valid immediately.
    const selectedKey=JSON.stringify([...this._selectedLights,...display.viaGroup].sort());
    if(!stateOnly||this._labelSelectionKey!==selectedKey||this._labelLayoutKey==null)this._repositionLabels();
    this._labelSelectionKey=selectedKey;
  }

  /** ---------- Canvas element live updates ---------- */
  _updateCanvasElements() {
    if (!this._hass || !this._config.canvas_elements) return;

    // Use a cache to skip DOM updates when values haven't changed
    if (!this._canvasElementCache) this._canvasElementCache = new Map();

    this._config.canvas_elements.forEach(el => {
      if (el.type === 'sensor' && el.entity) {
        const st = this._hass.states[el.entity];
        const value = st ? st.state : '—';
        const unit = el.suffix !== null ? el.suffix : (st?.attributes?.unit_of_measurement || '');
        const displayValue = `${el.prefix}${value}${unit}`;

        // Skip DOM update if value hasn't changed
        if (this._canvasElementCache.get(el.id) === displayValue) return;
        this._canvasElementCache.set(el.id, displayValue);

        const domEl = this.shadowRoot.querySelector(`.canvas-element[data-element-id="${CSS.escape(el.id)}"]`);
        if (!domEl) return;
        const valueEl = domEl.querySelector('.ce-value');
        if (valueEl) valueEl.textContent = displayValue;
      }
      // Template updates are push-based via _updateCanvasElement(), no polling needed
    });
  }

  _updateCanvasElement(elementId) {
    const el = this._config.canvas_elements?.find(e => e.id === elementId);
    if (!el) return;
    const domEl = this.shadowRoot?.querySelector(`.canvas-element[data-element-id="${CSS.escape(elementId)}"]`);
    if (!domEl) return;

    if (el.type === 'template') {
      const rendered = this._templateResults.get(elementId) || '';
      const valueEl = domEl.querySelector('.ce-value');
      if (valueEl) valueEl.textContent = rendered;
    }
  }

  /** ---------- Template subscription management ---------- */
  async _subscribeTemplates() {
    // Unsubscribe all existing template subscriptions
    this._unsubscribeTemplates();

    if (!this._hass?.connection) return;

    // H16: race guard. If `_subscribeTemplates` is invoked again before the
    // previous run's `await` resolves, the older `unsub` would otherwise be
    // stored into the new run's map (or the new run's `unsub` would be
    // overwritten by the old). Each invocation gets a generation token; a
    // stalled await whose generation doesn't match the current one is
    // immediately unsubscribed and discarded.
    this._templatesGeneration = (this._templatesGeneration || 0) + 1;
    const gen = this._templatesGeneration;

    const templateElements = (this._config.canvas_elements || [])
      .filter(el => el.type === 'template' && el.content);

    for (const el of templateElements) {
      try {
        const unsub = await this._hass.connection.subscribeMessage(
          (msg) => {
            // Stale callback: subscription belongs to a previous generation.
            if (gen !== this._templatesGeneration) return;
            this._templateResults.set(el.id, msg.result);
            this._updateCanvasElement(el.id);
          },
          {
            type: 'render_template',
            template: el.content,
          }
        );
        if (gen !== this._templatesGeneration) {
          // We were superseded while awaiting — drop this subscription on the floor.
          try { unsub(); } catch (_) { /* ignore */ }
        } else {
          this._templateSubscriptions.set(el.id, unsub);
        }
      } catch (err) {
        if (gen === this._templatesGeneration) {
          // Template rendering may not be available or template may be invalid
          this._templateResults.set(el.id, '');
        }
      }
    }
  }

  _unsubscribeTemplates() {
    for (const [, unsub] of this._templateSubscriptions) {
      if (typeof unsub === 'function') {
        try { unsub(); } catch (_) { /* ignore */ }
      }
    }
    this._templateSubscriptions.clear();
    this._templateResults.clear();
  }

  /** ---------- YAML generation ---------- */
  _generateYAML() {
    if(this._floorplanSource&&this._floorplanLocalConfig)return Object.entries(this._floorplanLocalConfig).map(([k,v])=>k+': '+JSON.stringify(v)).join('\n');
    const indent = '  ';
    const yamlLines = [`type: custom:spatial-light-color-card`];
    if (this._config.floorplan_geometry) yamlLines.push('floorplan_geometry: '+JSON.stringify(this._config.floorplan_geometry));
    if(this._config.dynamic_doors)yamlLines.push('dynamic_doors: true');
    if(this._config.glow_renderer==='shared')yamlLines.push('glow_renderer: shared');
    if(this._config.shared_field_resolution!==192)yamlLines.push('shared_field_resolution: '+this._config.shared_field_resolution);
    if(this._config.shared_field_backend!=='cpu')yamlLines.push('shared_field_backend: '+this._config.shared_field_backend);
    if(!this._config.shared_field_adaptive)yamlLines.push('shared_field_adaptive: false');
    if(!this._config.shared_field_crossfade)yamlLines.push('shared_field_crossfade: false');
    if (this._config.glow_walls?.length) yamlLines.push('glow_walls: '+JSON.stringify(this._config.glow_walls));
    if (Object.keys(this._config.glow_overrides||{}).length) yamlLines.push('glow_overrides: '+JSON.stringify(this._config.glow_overrides));
    if (this._config.glow) yamlLines.push('glow: '+JSON.stringify(this._config.glow));

    if (this._config.title) yamlLines.push('title: '+JSON.stringify(this._config.title));
    yamlLines.push(`canvas_height: ${this._config.canvas_height}`);
    if (this._config.aspect_ratio) {
      yamlLines.push(`aspect_ratio: "${this._config.aspect_ratio.w}:${this._config.aspect_ratio.h}"`);
    }
    yamlLines.push(`grid_size: ${this._config.grid_size}`);
    if (this._config.label_mode) yamlLines.push(`label_mode: ${this._config.label_mode}`);
    yamlLines.push(`always_show_controls: ${!!this._config.always_show_controls}`);
    yamlLines.push(`controls_below: ${!!this._config.controls_below}`);
    if(this._config.floating_controls_draggable)yamlLines.push('floating_controls_draggable: true');
    if(this._config.floating_controls_hide_during_selection===false)yamlLines.push('floating_controls_hide_during_selection: false');
    yamlLines.push(`show_entity_icons: ${!!this._config.show_entity_icons}`);
    if (this._config.show_power_button === false) yamlLines.push('show_power_button: false');
    yamlLines.push(`switch_single_tap: ${!!this._config.switch_single_tap}`);
    if (this._config.undo) yamlLines.push('undo: true');
    if (this._config.undo_external === false) yamlLines.push('undo_external: false');
    if (this._config.mobile_controls_layout === 'centered') yamlLines.push('mobile_controls_layout: centered');
    if (this._config.highlight_group_members === false) yamlLines.push('highlight_group_members: false');
    if (this._config.group_diamond === false) yamlLines.push('group_diamond: false');
    if (this._config.light_single_tap) yamlLines.push('light_single_tap: true');
    if (this._config.canvas_touch_scroll === false) yamlLines.push('canvas_touch_scroll: false');
    if (['lasso','hold_lasso'].includes(this._config.selection_shape)) yamlLines.push('selection_shape: '+this._config.selection_shape);
    if(this._config.show_multi_select)yamlLines.push('show_multi_select: true');
    if(this._config.auto_room_detection)yamlLines.push('auto_room_detection: true');
    if(this._config.floating_controls_auto_place)yamlLines.push('floating_controls_auto_place: true');
    if(!this._config.floating_controls_compact)yamlLines.push('floating_controls_compact: false');
    if(this._config.relative_brightness)yamlLines.push('relative_brightness: true');
    if(!this._config.show_save_scene)yamlLines.push('show_save_scene: false');
    if(this._config.script_buttons.length)yamlLines.push('script_buttons: '+JSON.stringify(this._config.script_buttons));
    if (this._config.tap_room_to_select) yamlLines.push('tap_room_to_select: true');
    if (this._config.selection_zones.length) yamlLines.push('selection_zones: '+JSON.stringify(this._config.selection_zones));
    if (this._config.group_selection_exclusions.length) yamlLines.push('group_selection_exclusions: '+JSON.stringify(this._config.group_selection_exclusions));
    if (this._config.theme_mode && this._config.theme_mode !== 'auto') {
      yamlLines.push(`theme_mode: ${this._config.theme_mode}`);
    }
    if (this._config.theme && Object.keys(this._config.theme).length > 0) {
      yamlLines.push('theme:');
      for (const [k, v] of Object.entries(this._config.theme)) {
        yamlLines.push(typeof v === 'string' ? `  ${k}: "${v}"` : `  ${k}: ${v}`);
      }
    }
    yamlLines.push(`icon_style: ${this._config.icon_style}`);
    if (this._config.default_entity) yamlLines.push(`default_entity: ${this._config.default_entity}`);
    if (Number.isFinite(this._config.temperature_min)) yamlLines.push(`temperature_min: ${this._config.temperature_min}`);
    if (Number.isFinite(this._config.temperature_max)) yamlLines.push(`temperature_max: ${this._config.temperature_max}`);

    // Light size settings
    if (this._config.light_size !== 56) yamlLines.push(`light_size: ${this._config.light_size}`);
    if (this._config.minimal_ui) yamlLines.push('minimal_ui: true');
    if (this._config.icon_only_mode) yamlLines.push(`icon_only_mode: true`);
    if(this._config.icon_rotation)yamlLines.push('icon_rotation: '+this._config.icon_rotation);
    if(this._config.icon_mirror!=='none')yamlLines.push('icon_mirror: '+this._config.icon_mirror);
    for(const k of ['icon_rotation_overrides','icon_mirror_overrides','style_overrides'])if(Object.keys(this._config[k]||{}).length)yamlLines.push(k+': '+JSON.stringify(this._config[k]));
    if(this._config.custom_css)yamlLines.push('custom_css: '+JSON.stringify(this._config.custom_css));
    if(this._config.effect_presets?.length)yamlLines.push('effect_presets: '+JSON.stringify(this._config.effect_presets));
    if(this._config.effect_filter_default!=='any')yamlLines.push('effect_filter_default: '+this._config.effect_filter_default);
    if(this._config.effect_filter_selected!=='all')yamlLines.push('effect_filter_selected: '+this._config.effect_filter_selected);

    // Per-entity size overrides
    if (this._config.size_overrides && Object.keys(this._config.size_overrides).length) {
      yamlLines.push('size_overrides:');
      Object.entries(this._config.size_overrides).forEach(([entity, size]) => {
        yamlLines.push(`${indent}${entity}: ${size}`);
      });
    }

    // Per-entity icon-only overrides
    if (this._config.icon_only_overrides && Object.keys(this._config.icon_only_overrides).length) {
      yamlLines.push('icon_only_overrides:');
      Object.entries(this._config.icon_only_overrides).forEach(([entity, val]) => {
        yamlLines.push(`${indent}${entity}: ${val}`);
      });
    }

    // Colors
    if (this._config.switch_on_color !== '#ffa500') yamlLines.push(`switch_on_color: "${this._config.switch_on_color}"`);
    if (this._config.switch_off_color !== '#3a3a3a') yamlLines.push(`switch_off_color: "${this._config.switch_off_color}"`);
    if (this._config.scene_color !== '#6366f1') yamlLines.push(`scene_color: "${this._config.scene_color}"`);
    if (this._config.binary_sensor_on_color !== '#4caf50') yamlLines.push(`binary_sensor_on_color: "${this._config.binary_sensor_on_color}"`);
    if (this._config.binary_sensor_off_color !== '#2a2a2a') yamlLines.push(`binary_sensor_off_color: "${this._config.binary_sensor_off_color}"`);

    if (this._config.color_overrides && Object.keys(this._config.color_overrides).length) {
      yamlLines.push('color_overrides:');
      Object.entries(this._config.color_overrides).forEach(([entity, val]) => {
        if (typeof val === 'string') {
          yamlLines.push(`${indent}${entity}: "${val}"`);
        } else {
          yamlLines.push(`${indent}${entity}:`);
          if (val.state_on) yamlLines.push(`${indent}${indent}state_on: "${val.state_on}"`);
          if (val.state_off) yamlLines.push(`${indent}${indent}state_off: "${val.state_off}"`);
        }
      });
    }

    if (this._config.color_presets && this._config.color_presets.length) {
      yamlLines.push('color_presets:');
      this._config.color_presets.forEach(color => {
        yamlLines.push(`${indent}- "${color}"`);
      });
    }
    if (this._config.show_live_colors) yamlLines.push(`show_live_colors: true`);
    if (this._config.group_presets.length) yamlLines.push('group_presets: ' + JSON.stringify(this._config.group_presets));
    if (this._config.show_matching_scenes) yamlLines.push('show_matching_scenes: true');
    if (this._config.always_show_scenes) yamlLines.push('always_show_scenes: true');
    if (this._config.scene_label !== 'Spatial Lights') yamlLines.push('scene_label: ' + (this._config.scene_label ? JSON.stringify(this._config.scene_label) : 'false'));
    if (!this._config.shuffle_colors) yamlLines.push('shuffle_colors: false');
    if (Object.keys(this._config.scene_members).length) yamlLines.push('scene_members: ' + JSON.stringify(this._config.scene_members));
    if (Object.keys(this._config.scene_previews||{}).length) yamlLines.push('scene_previews: ' + JSON.stringify(this._config.scene_previews));

    // Adaptive Lighting: emit only what deviates from the defaults
    const al = this._config.adaptive_lighting;
    if (al) {
      const alLines = [];
      if (al.enabled) alLines.push(`${indent}enabled: true`);
      if (al.switch) alLines.push(`${indent}switch: ${al.switch}`);
      if (al.name !== 'Adaptive') alLines.push(`${indent}name: ${al.name}`);
      if (al.icon !== 'mdi:theme-light-dark') alLines.push(`${indent}icon: ${al.icon}`);
      if (al.transition != null) alLines.push(`${indent}transition: ${al.transition}`);
      if (al.turn_on_lights) alLines.push(`${indent}turn_on_lights: true`);
      if (!al.adapt_brightness) alLines.push(`${indent}adapt_brightness: false`);
      if (!al.adapt_color) alLines.push(`${indent}adapt_color: false`);
      if (al.prefer_rgb_color) alLines.push(`${indent}prefer_rgb_color: true`);
      if (!al.clear_manual_control) alLines.push(`${indent}clear_manual_control: false`);
      if (alLines.length) {
        yamlLines.push('adaptive_lighting:');
        yamlLines.push(...alLines);
      }
    }

    if (this._config.label_overrides && Object.keys(this._config.label_overrides).length) {
      yamlLines.push('label_overrides:');
      Object.entries(this._config.label_overrides).forEach(([entity, label]) => {
        yamlLines.push(`${indent}${entity}: ${label}`);
      });
    }

    if (this._config.background_image) {
      const bg = this._config.background_image;
      if (typeof bg === 'string') {
        yamlLines.push(`background_image: ${bg}`);
      } else {
        yamlLines.push('background_image:');
        if (bg.url) yamlLines.push(`${indent}url: ${JSON.stringify(bg.url)}`);
        if(bg.auto_aspect)yamlLines.push(`${indent}auto_aspect: true`);
        if (bg.size) yamlLines.push(`${indent}size: ${bg.size}`);
        if (bg.position) yamlLines.push(`${indent}position: ${bg.position}`);
        if (bg.repeat) yamlLines.push(`${indent}repeat: ${bg.repeat}`);
        if (bg.blend_mode) yamlLines.push(`${indent}blend_mode: ${bg.blend_mode}`);
        if (bg.opacity !== undefined) yamlLines.push(`${indent}opacity: ${bg.opacity}`);
      }
    }

    yamlLines.push(this._config.entities.length?'entities:':'entities: []');
    this._config.entities.forEach(ent => { yamlLines.push(`${indent}- ${ent}`); });

    yamlLines.push(Object.keys(this._config.positions).length?'positions:':'positions: {}');
    Object.entries(this._config.positions).forEach(([ent, pos]) => {
      yamlLines.push(`${indent}${ent}:`);
      yamlLines.push(`${indent}${indent}x: ${Number(pos.x.toFixed ? pos.x.toFixed(2) : pos.x)}`);
      yamlLines.push(`${indent}${indent}y: ${Number(pos.y.toFixed ? pos.y.toFixed(2) : pos.y)}`);
    });

    // Canvas elements
    if (this._config.canvas_elements && this._config.canvas_elements.length) {
      yamlLines.push('canvas_elements:');
      this._config.canvas_elements.forEach(el => {
        yamlLines.push(`${indent}- type: ${el.type}`);
        if (el.id && !el.id.startsWith('canvas_el_')) yamlLines.push(`${indent}${indent}id: ${el.id}`);
        yamlLines.push(`${indent}${indent}position:`);
        yamlLines.push(`${indent}${indent}${indent}x: ${Number(el.position.x.toFixed ? el.position.x.toFixed(2) : el.position.x)}`);
        yamlLines.push(`${indent}${indent}${indent}y: ${Number(el.position.y.toFixed ? el.position.y.toFixed(2) : el.position.y)}`);
        if (el.icon) yamlLines.push(`${indent}${indent}icon: ${el.icon}`);
        if (el.label) yamlLines.push(`${indent}${indent}label: "${el.label}"`);
        if (el.entity) yamlLines.push(`${indent}${indent}entity: ${el.entity}`);
        if (el.content) yamlLines.push(`${indent}${indent}content: "${el.content}"`);
        if (el.type === 'link' && el.size !== 40) yamlLines.push(`${indent}${indent}size: ${el.size}`);
        if (el.show_background === false) yamlLines.push(`${indent}${indent}show_background: false`);
        if (el.type === 'sensor') {
          if (el.prefix) yamlLines.push(`${indent}${indent}prefix: "${el.prefix}"`);
          if (el.suffix !== null) yamlLines.push(`${indent}${indent}suffix: "${el.suffix}"`);
          if (!el.show_icon) yamlLines.push(`${indent}${indent}show_icon: false`);
        }
        const writeAction = (key, action) => {
          if (!action || action.action === 'none') return;
          yamlLines.push(`${indent}${indent}${key}:`);
          yamlLines.push(`${indent}${indent}${indent}action: ${action.action}`);
          if (action.navigation_path) yamlLines.push(`${indent}${indent}${indent}navigation_path: ${action.navigation_path}`);
          if (action.url_path) yamlLines.push(`${indent}${indent}${indent}url_path: ${action.url_path}`);
          if (action.entity) yamlLines.push(`${indent}${indent}${indent}entity: ${action.entity}`);
          if (action.service) yamlLines.push(`${indent}${indent}${indent}service: ${action.service}`);
          if(action.service_data)yamlLines.push(`${indent}${indent}${indent}service_data: ${JSON.stringify(action.service_data)}`);
          else if(action.data)yamlLines.push(`${indent}${indent}${indent}data: ${JSON.stringify(action.data)}`);
        };
        writeAction('tap_action', el.tap_action);
        writeAction('hold_action', el.hold_action);
        writeAction('double_tap_action', el.double_tap_action);
        if (el.style && Object.keys(el.style).length) {
          yamlLines.push(`${indent}${indent}style:`);
          Object.entries(el.style).forEach(([key, val]) => {
            yamlLines.push(`${indent}${indent}${indent}${key}: ${typeof val === 'string' ? `"${val}"` : val}`);
          });
        }
      });
    }

    return `${yamlLines.join('\n')}\n`;
  }

  // Approximate card size for Lovelace masonry layout. 50px per row of canvas
  // height + 1 row for the controls area. With aspect_ratio the height is
  // width-dependent; estimate against a typical ~500px masonry column.
  getCardSize() {
    const ar = this._config && (this._config.aspect_ratio || (this._config.background_image?.auto_aspect?this._autoImageRatio:null));
    const h = ar ? 500 * (ar.h / ar.w) : ((this._config && this._config.canvas_height) || 450);
    return Math.max(3, Math.ceil(h / 50) + 1);
  }
  // Hint to the modern grid/sections layout: full-width works best because
  // the card has its own internal layout and controls.
  getLayoutOptions() {
    return { grid_columns: 4, grid_rows: 'auto', grid_min_columns: 2 };
  }
  static getConfigElement() {
    return document.createElement('spatial-light-color-card-editor');
  }
  static getStubConfig(hass, entities) {
    const lights = Array.isArray(entities)
      ? entities.filter(e => typeof e === 'string' && e.startsWith('light.')).slice(0, 3)
      : [];
    return {
      entities: lights, positions: {}, title: '', setup_pending:true,
      canvas_height: 450, grid_size: 25, label_mode: 'smart',
      always_show_controls: false, controls_below: true,
      default_entity: null, show_entity_icons: true, icon_style: 'mdi',
      light_size: 56, icon_only_mode: false, size_overrides: {}, icon_only_overrides: {},
      icon_rotation: 0, icon_rotation_overrides: {}, icon_mirror: 'none', icon_mirror_overrides: {},
      // Aligned with `setConfig` defaults so removing the field from YAML doesn't
      // visually change the card's appearance.
      switch_on_color: '#ffa500', switch_off_color: '#3a3a3a', scene_color: '#6366f1',
      binary_sensor_on_color: '#4caf50', binary_sensor_off_color: '#2a2a2a',
      color_presets: [],
      show_live_colors: false,
      canvas_elements: [],
    };
  }
}

/** ---------- Visual Card Editor ---------- */
class SpatialLightColorCardEditor extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._config = {};
    this._hass = null;
    this._configFromEditor = false;
    this._editorId = Math.random().toString(36).substr(2, 9);
    /**
     * Whether "Edit Positions" is on. Editor-instance state only — it is
     * broadcast to the preview card over window events and NEVER written
     * into the config (older versions persisted `_edit_positions` on save,
     * leaving live dashboards stuck in reposition mode).
     */
    this._editPositionsActive = false;
    this._boundPreviewHello = null;
    this._expandedEntity = null;
    this._expandedCanvasElement = null;
    this._boundPositionHandler = null;
    this._haElementsLoaded = false;
    this._positionHistory = [];
    this._positionRedoStack = [];
    this._boundEditorKeyDown = null;
    this._ceIdCounter = 0;
    this._collapsedSections = null; // Track section collapsed state across re-renders
  }

  async connectedCallback() {
    this._boundPositionHandler = (e) => {
      if (e.detail && e.detail.editorId === this._editorId) {
        if (e.detail.positions) {
          this._pushPositionHistory();
          if (!this._config.positions) this._config.positions = {};
          this._config.positions = e.detail.positions;
        }
        // Also handle canvas element position changes from drag
        if (e.detail.canvas_elements && Array.isArray(e.detail.canvas_elements)) {
          this._config.canvas_elements = e.detail.canvas_elements;
        }
        this._fireConfigChanged();
      }
    };
    window.addEventListener('spatial-card-positions-changed', this._boundPositionHandler);

    // HA recreates the preview card on config changes; each new instance
    // says hello and gets the current edit-mode state back synchronously.
    this._boundPreviewHello = (e) => {
      if (e.detail && typeof e.detail.reply === 'function') {
        e.detail.reply(this._editorId, this._editPositionsActive);
      }
    };
    window.addEventListener('spatial-card-preview-hello', this._boundPreviewHello);

    this._boundEditorKeyDown = (e) => {
      // Never steal undo/redo from text editing. This runs in the capture
      // phase on window, so check the event's deep target (composedPath()[0]
      // pierces shadow DOM — document.activeElement only reports the host)
      // and let editable elements keep their native chords.
      const path = (typeof e.composedPath === 'function') ? e.composedPath() : [];
      // The modal owns its own transactional geometry undo stack. Do not
      // intercept its shortcuts in the outer editor's capture-phase handler.
      if(path.some(el=>el?.tagName==='DIALOG'&&el.open))return;
      const deepTarget = path.length ? path[0] : e.target;
      const isEditable = deepTarget && deepTarget.tagName && (
        deepTarget.tagName === 'INPUT' ||
        deepTarget.tagName === 'TEXTAREA' ||
        deepTarget.tagName === 'SELECT' ||
        deepTarget.isContentEditable
      );
      if (isEditable) return;
      if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey) {
        if (this._positionHistory.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          this._undoPositions();
        }
      } else if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || (e.key === 'Z' && e.shiftKey) || (e.key === 'z' && e.shiftKey))) {
        if (this._positionRedoStack.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          this._redoPositions();
        }
      }
    };
    // Use capture so we intercept before the card's own handler
    window.addEventListener('keydown', this._boundEditorKeyDown, true);

    // Force HA to load lazy custom elements (ha-entity-picker, ha-switch, etc.)
    if (!this._haElementsLoaded) {
      await this._loadHAElements();
      this._haElementsLoaded = true;
      // Re-render now that elements are available
      if (this._config.entities && !this.shadowRoot.querySelector('dialog[open]')) {
        this._render();
      }
    }
    this._maybeOpenSetupWizard();
  }

  async _loadHAElements() {
    // ha-entity-picker and ha-switch are lazy-loaded by HA.
    // We must trigger their loading before we can use them.
    if (!customElements.get('ha-entity-picker')) {
      // Method 1: loadCardHelpers (most reliable)
      try {
        if (window.loadCardHelpers) {
          const helpers = await window.loadCardHelpers();
          if (helpers) {
            // Creating an entities card element forces HA to load ha-entity-picker
            const card = await helpers.createCardElement({ type: 'entities', entities: [] });
            if (card) {
              // Trigger the card to load its editor elements
              await card.constructor?.getConfigElement?.();
            }
          }
        }
      } catch (_) { /* ignore */ }

      // Method 2: Wait for custom element to be defined (with timeout)
      if (!customElements.get('ha-entity-picker')) {
        try {
          await Promise.race([
            customElements.whenDefined('ha-entity-picker'),
            new Promise(resolve => setTimeout(resolve, 3000)),
          ]);
        } catch (_) { /* ignore */ }
      }
    }

    // ha-picture-upload is lazy-loaded. Trigger loading by briefly mounting
    // a ha-form with a media selector, which imports ha-picture-upload as a dependency.
    if (!customElements.get('ha-picture-upload')) {
      try {
        const form = document.createElement('ha-form');
        form.schema = [{ name: '_', selector: { media: { image_upload: true } } }];
        form.data = {};
        form.computeLabel = () => '';
        if (this._hass) form.hass = this._hass;
        form.style.display = 'none';
        this.shadowRoot.appendChild(form);
        await Promise.race([
          customElements.whenDefined('ha-picture-upload'),
          new Promise(resolve => setTimeout(resolve, 5000)),
        ]);
        form.remove();
      } catch (_) { /* ignore */ }
    }
  }

  disconnectedCallback() {
    if (this._boundPositionHandler) {
      window.removeEventListener('spatial-card-positions-changed', this._boundPositionHandler);
      this._boundPositionHandler = null;
    }
    if (this._boundEditorKeyDown) {
      window.removeEventListener('keydown', this._boundEditorKeyDown, true);
      this._boundEditorKeyDown = null;
    }
    if (this._boundPreviewHello) {
      window.removeEventListener('spatial-card-preview-hello', this._boundPreviewHello);
      this._boundPreviewHello = null;
    }
    this._positionHistory = [];
    this._positionRedoStack = [];
    if (this._editPositionsActive) {
      this._editPositionsActive = false;
      window.dispatchEvent(new CustomEvent('spatial-card-edit-mode', {
        detail: { editorId: this._editorId, active: false },
      }));
    }
  }

  set hass(hass) {
    const hadHass = !!this._hass;
    this._hass = hass;
    this._setupEntityPickers();
    // Re-render when hass first becomes available so effect dropdowns populate
    if (!hadHass && hass && this._config.entities && !this.shadowRoot.querySelector('dialog[open]')) {
      this._render();
    }
    this._maybeOpenSetupWizard();
  }

  _ensureCanvasElementIds() {
    const els = this._config.canvas_elements;
    if (!Array.isArray(els)) return;
    // Find the highest existing numeric suffix to set the counter above it
    const existingIds = new Set();
    for (const el of els) {
      if (el && el.id) {
        existingIds.add(el.id);
        const m = /^canvas_el_(\d+)$/.exec(el.id);
        if (m) {
          const n = parseInt(m[1], 10) + 1;
          if (n > this._ceIdCounter) this._ceIdCounter = n;
        }
      }
    }
    // Assign IDs to elements that don't have one
    for (const el of els) {
      if (el && !el.id) {
        el.id = this._generateCanvasElementId(existingIds);
      }
    }
  }

  _generateCanvasElementId(existingIds) {
    if (!existingIds) {
      existingIds = new Set();
      const els = this._config.canvas_elements;
      if (Array.isArray(els)) {
        for (const el of els) {
          if (el && el.id) existingIds.add(el.id);
        }
      }
    }
    let id;
    do {
      id = `canvas_el_${this._ceIdCounter++}`;
    } while (existingIds.has(id));
    existingIds.add(id);
    return id;
  }

  setConfig(config) {
    if (config.easy_floorplan) config = SpatialLightColorCard.importEasyFloorplan(config.easy_floorplan,config.easy_floorplan_floor,config).config;
    if(this.shadowRoot.querySelector('dialog[open]')&&JSON.stringify(config)===JSON.stringify(this._config))return;
    this._config = JSON.parse(JSON.stringify(config));
    if(this._config.easy_floorplan_source && !Array.isArray(this._config.entities))this._config.entities=[];
    // Strip edit-session flags that older versions persisted into saved
    // configs — the next save then writes clean YAML. Edit mode itself
    // lives in _editPositionsActive, never in config.
    delete this._config._edit_positions;
    delete this._config._editor_id;
    this._ensureCanvasElementIds();
    if (this._configFromEditor) {
      this._configFromEditor = false;
      return;
    }
    this._render();
  }

  /**
   * Parse custom shape text from a textarea into [[angle, radius], ...] array.
   * Accepts one "angle, radius" pair per line. Returns null if fewer than 3 valid points.
   */
  _parseCustomShapeText(text) {
    if (!text || !text.trim()) return null;
    const points = [];
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
      const parts = trimmed.split(/[\s,]+/);
      if (parts.length >= 2) {
        const angle = Number(parts[0]);
        const radius = Number(parts[1]);
        if (Number.isFinite(angle) && Number.isFinite(radius)) {
          points.push([((angle % 360) + 360) % 360, Math.max(0, Math.min(2, radius))]);
        }
      }
    }
    return points.length >= 3 ? points : null;
  }

  _fireConfigChanged() {
    this._configFromEditor = true;
    const config = JSON.parse(JSON.stringify(this._config));
    // Defense in depth: edit-session flags must never reach a saved config.
    delete config._edit_positions;
    delete config._editor_id;
    // Clean effect_presets: omit empty default values for clean YAML
    if (Array.isArray(config.effect_presets)) {
      config.effect_presets = config.effect_presets.map(ep => {
        const clean = { effect: ep.effect, icon: ep.icon };
        if (Array.isArray(ep.lights) && ep.lights.length > 0) clean.lights = ep.lights;
        if (ep.filter_default) clean.filter_default = ep.filter_default;
        if (ep.filter_selected) clean.filter_selected = ep.filter_selected;
        return clean;
      });
    }
    this.dispatchEvent(new CustomEvent('config-changed', {
      detail: { config },
      bubbles: true,
      composed: true,
    }));
    requestAnimationFrame(() => { this._configFromEditor = false; });
  }

  _pushPositionHistory() {
    const snapshot = JSON.parse(JSON.stringify(this._config.positions || {}));
    // Avoid duplicate consecutive snapshots
    const last = this._positionHistory[this._positionHistory.length - 1];
    if (last && JSON.stringify(last) === JSON.stringify(snapshot)) return;
    this._positionHistory.push(snapshot);
    // New action clears redo stack
    this._positionRedoStack = [];
    // Cap history at 50 entries
    if (this._positionHistory.length > 50) this._positionHistory.shift();
    this._updateUndoRedoButtons();
  }

  _undoPositions() {
    if (this._positionHistory.length === 0) return;
    // Push current state to redo stack
    this._positionRedoStack.push(JSON.parse(JSON.stringify(this._config.positions || {})));
    this._config.positions = this._positionHistory.pop();
    this._fireConfigChanged();
    this._updateUndoRedoButtons();
  }

  _redoPositions() {
    if (this._positionRedoStack.length === 0) return;
    // Push current state to undo stack
    this._positionHistory.push(JSON.parse(JSON.stringify(this._config.positions || {})));
    this._config.positions = this._positionRedoStack.pop();
    this._fireConfigChanged();
    this._updateUndoRedoButtons();
  }

  _updateUndoRedoButtons() {
    if (!this.shadowRoot) return;
    const undoBtn = this.shadowRoot.getElementById('undoPositionsBtn');
    const redoBtn = this.shadowRoot.getElementById('redoPositionsBtn');
    if (undoBtn) undoBtn.disabled = this._positionHistory.length === 0;
    if (redoBtn) redoBtn.disabled = this._positionRedoStack.length === 0;
  }

  _setupEntityPickers() {
    if (!this._hass || !this.shadowRoot) return;
    this.shadowRoot.querySelectorAll('ha-entity-picker').forEach(picker => {
      picker.hass = this._hass;
      // Canvas element pickers allow all domains
      if (!picker.hasAttribute('data-no-domain-filter') && (!picker.includeDomains || picker.includeDomains.length === 0)) {
        picker.includeDomains = ['light', 'switch', 'scene', 'input_boolean', 'binary_sensor'];
      }
    });
    // Set default entity picker value
    const defPicker = this.shadowRoot.getElementById('cfgDefaultEntity');
    if (defPicker) {
      defPicker.value = this._config.default_entity || '';
    }
    // Set hass on background image uploader
    if (this._bgUploadEl) {
      this._bgUploadEl.hass = this._hass;
    }
  }

  _initBgUpload(bgUrl) {
    const container = this.shadowRoot?.getElementById('cfgBgImageContainer');
    if (!container) return;

    // If already created, just update value and hass
    if (this._bgUploadEl) {
      this._bgUploadEl.value = bgUrl || null;
      if (this._hass) this._bgUploadEl.hass = this._hass;
      return;
    }

    // Wait for ha-picture-upload to be defined, then create it
    const create = () => {
      if (this._bgUploadEl) return;
      const el = document.createElement('ha-picture-upload');
      el.setAttribute('select-media', '');
      el.value = bgUrl || null;
      if (this._hass) el.hass = this._hass;
      el.addEventListener('change', () => {
        const val = el.value || '';
        if (val) {
          if (this._config.background_image && typeof this._config.background_image === 'object') {
            this._config.background_image.url = val;
          } else {
            this._config.background_image = val;
          }
        } else {
          // Preserve non-URL settings (size, position, etc.) so they apply to the next picked image
          if (this._config.background_image && typeof this._config.background_image === 'object') {
            delete this._config.background_image.url;
            if (Object.keys(this._config.background_image).length === 0) {
              this._config.background_image = null;
            }
          } else {
            this._config.background_image = null;
          }
        }
        this._fireConfigChanged();
      });
      container.appendChild(el);
      this._bgUploadEl = el;
    };

    if (customElements.get('ha-picture-upload')) {
      create();
    } else {
      customElements.whenDefined('ha-picture-upload').then(create);
    }
  }

  _getEntityName(entityId) {
    if (this._hass && this._hass.states[entityId]) {
      return this._hass.states[entityId].attributes.friendly_name || entityId;
    }
    return entityId;
  }

  _getDomainIcon(entityId) {
    const domain = entityId.split('.')[0];
    const map = { light: 'mdi:lightbulb', switch: 'mdi:toggle-switch', scene: 'mdi:palette', input_boolean: 'mdi:toggle-switch-outline', binary_sensor: 'mdi:eye' };
    return map[domain] || 'mdi:help-circle';
  }

  _esc(str) {
    return String(str).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  _editorStyles() {
    return `
      :host { display: block; }
      .card-config { display: flex; flex-direction: column; gap: 16px; }
      .settings-search { display:flex; flex-direction:column; gap:4px; }
      .settings-search input { width:100%; box-sizing:border-box; font:inherit; padding:10px 12px; border:1px solid var(--divider-color,#aaa); border-radius:8px; background:var(--card-background-color,#fff); color:var(--primary-text-color,#222); }
      .card-config .section[hidden] { display:none!important; }
      .setup-dialog { width:min(94vw,680px); max-height:90dvh; overflow:auto; padding:20px; border:1px solid var(--divider-color,#888); border-radius:12px; background:var(--card-background-color,#fff); color:var(--primary-text-color,#222); }
      .setup-dialog::backdrop { background:rgba(0,0,0,.5); }
      .setup-entry { display:flex; flex-direction:column; gap:10px; }
      .setup-primary { color:var(--text-primary-color,#fff)!important; background:var(--primary-color,#03a9f4)!important; border:0!important; border-radius:8px; padding:12px 14px; font:inherit; font-weight:600!important; cursor:pointer; }
      .setup-secondary { background:none; color:var(--primary-color,#03a9f4); border:0; padding:8px; font:inherit; cursor:pointer; }
      .setup-entry-actions { display:flex; flex-wrap:wrap; gap:8px; }
      .setup-steps { display:flex; gap:6px; margin:14px 0; }
      .setup-steps span { flex:1; font-size:12px; padding:7px 2px; border-bottom:3px solid var(--divider-color,#ddd); color:var(--secondary-text-color,#666); }
      .setup-steps span[aria-current="step"] { border-color:var(--primary-color,#03a9f4); color:var(--primary-text-color,#222); font-weight:600; }
      .setup-dialog [hidden] { display:none!important; }
      .setup-dialog h3 { font-size:19px; margin:10px 0 4px; }
      .setup-dialog .setup-description { color:var(--secondary-text-color,#666); margin:0 0 12px; font-size:14px; }
      .setup-options button { position:relative; padding:12px 14px; }
      .setup-options button[aria-pressed="true"] { box-shadow:inset 0 0 0 1px var(--primary-color,#03a9f4); }
      .setup-light-list summary { cursor:pointer; padding:6px; }
      .setup-light-list summary label { display:inline-flex!important; margin:0!important; }
      .setup-preview { padding:8px; border:1px solid var(--divider-color,#aaa); border-radius:8px; max-height:220px; overflow:hidden; }
      .setup-preview svg { width:100%; max-height:200px; display:block; --surface-primary:var(--card-background-color,#fff); --text-primary:var(--primary-text-color,#222); --text-secondary:var(--secondary-text-color,#666); --accent-primary:var(--primary-color,#03a9f4); }
      .setup-review-options { display:flex; flex-direction:column; gap:10px; margin:14px 0; }
      .setup-review-options label { display:flex; gap:8px; align-items:flex-start; font-size:14px; }
      .setup-review-options small { display:block; color:var(--secondary-text-color,#666); }
      .advanced-fields { margin:8px 0; padding:8px; border:1px solid var(--divider-color,#ddd); border-radius:8px; }
      .advanced-fields summary { cursor:pointer; font-weight:500; padding:4px 0; }
      .advanced-fields[open] > *:not(summary) { margin-top:8px; }
      .collection-block { border:1px solid var(--divider-color,#ddd); border-radius:8px; padding:12px; display:flex; flex-direction:column; gap:8px; }
      .collection-member { display:flex; align-items:center; gap:8px; flex-wrap:wrap; padding:6px 0; }
      .collection-member small { color:var(--secondary-text-color,#666); flex:1; overflow-wrap:anywhere; }
      .preview-color-row { display:flex; gap:6px; flex-wrap:wrap; align-items:center; }
      .preview-color-item { display:flex; gap:0; align-items:center; border-radius:8px; overflow:hidden; border:1px solid var(--divider-color,#aaa); }
      .preview-color-item input[type=color] { width:38px; height:38px; padding:2px; border:0; cursor:pointer; }
      .preview-color-item button { padding:6px 8px; border:0; border-radius:0; }
      .combination-member { display:flex; flex-direction:column; align-items:stretch; border-top:1px solid var(--divider-color,#ddd); }
      .collection-dialog textarea { width:100%; min-width:0; background:var(--secondary-background-color,#eee); color:inherit; border:1px solid var(--divider-color,#aaa); padding:7px; border-radius:5px; font:inherit; }
      .geometry-setup-progress { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; padding:10px 12px; border-bottom:1px solid var(--divider-color,#ddd); }
      .geometry-setup-progress small { display:block; color:var(--secondary-text-color,#666); }
      .setup-top,.setup-bottom { display:flex; align-items:center; justify-content:space-between; gap:8px; }
      .setup-bottom { justify-content:flex-end; }
      .setup-options { display:grid; gap:6px; }
      .setup-dialog button { font:inherit; color:inherit; border:1px solid var(--divider-color,#bbb); background:var(--secondary-background-color,#eee); border-radius:8px; padding:9px 12px; cursor:pointer; }
      .setup-options button { text-align:left; display:flex; flex-direction:column; gap:4px; }
      .setup-options button[aria-pressed="true"] { border-color:var(--primary-color,#03a9f4); }
      .setup-dialog button:disabled { opacity:.45; }
      .setup-options small,.setup-message { color:var(--secondary-text-color,#666); }
      .setup-fields { display:flex; flex-direction:column; gap:8px; margin-top:14px; }
      .setup-fields label { display:flex; flex-direction:column; gap:4px; }
      .setup-fields label:has(input[type=checkbox]) { flex-direction:row; align-items:center; }
      .setup-fields input:not([type=checkbox]),.setup-fields select { font:inherit; color:inherit; background:var(--secondary-background-color,#eee); padding:7px; border:1px solid var(--divider-color,#aaa); border-radius:5px; }
      .setup-light-list { max-height:220px; overflow:auto; }
      .setup-multi { display:flex; align-items:center; gap:6px; margin-top:12px; }
      .setup-light-list details { margin:6px 0; }
      .setup-light-list details label { margin:5px 0 5px 10px; }

      .geometry-editor-dialog { box-sizing:border-box; border:1px solid var(--divider-color,#777); border-radius:12px; width:min(96vw,1400px); height:min(94dvh,1050px); max-width:96vw; max-height:94dvh; padding:0; background:var(--card-background-color,#fff); color:var(--primary-text-color,#222); }
      .geometry-editor-dialog[open] { display:flex; flex-direction:column; }
      .geometry-editor-dialog::backdrop { background:rgba(0,0,0,.55); }
      .geometry-editor-top,.geometry-toolbar { display:flex; gap:8px; flex-wrap:wrap; align-items:center; padding:12px; border-bottom:1px solid var(--divider-color,#ddd); }
      .geometry-editor-top { justify-content:space-between; }
      .geometry-editor-top>div { display:flex; flex-wrap:wrap; gap:6px; }
      .geometry-editor-dialog button { font:inherit; color:inherit; background:var(--secondary-background-color,#eee); border:1px solid var(--divider-color,#aaa); border-radius:7px; padding:8px 12px; cursor:pointer; }
      .geometry-editor-dialog button[aria-pressed="true"],.geometry-editor-dialog button.ge-primary { background:var(--primary-color,#03a9f4); color:var(--text-primary-color,#fff); border-color:transparent; }
      .geometry-editor-dialog button:disabled { opacity:.4; cursor:default; }
      .geometry-editor-dialog button[hidden] { display:none; }
      .geometry-placement { display:flex; align-items:center; gap:8px; flex-wrap:wrap; padding:8px 12px; border-bottom:1px solid var(--divider-color,#ddd); }
      .geometry-placement[hidden] { display:none; }
      .geometry-placement select { min-width:0; flex:1 1 160px; max-width:100%; padding:8px; color:inherit; background:var(--card-background-color,#fff); border:1px solid var(--divider-color,#aaa); border-radius:6px; }
      .geometry-placement small { flex-basis:100%; color:var(--secondary-text-color,#666); }
      .geometry-editor-body { display:grid; grid-template-columns:minmax(0,1fr) minmax(170px,240px); flex:1; min-height:0; overflow:auto; }
      .geometry-workspace { min-width:0; padding:12px; overflow:auto; }
      .geometry-zoom { display:flex; align-items:center; gap:4px; margin-left:auto; }
      .ge-check-issue { display:flex; flex-wrap:wrap; gap:4px; align-items:center; justify-content:space-between; font-size:12px; }
      .geometry-plan { position:relative; width:100%; max-width:100%; border:1px solid var(--divider-color,#aaa); background:var(--card-background-color,#fff); overflow:hidden; --surface-primary:var(--card-background-color,#fff); --text-primary:var(--primary-text-color,#222); --text-secondary:var(--secondary-text-color,#666); --accent-primary:var(--primary-color,#03a9f4); }
      .geometry-drawing,.geometry-hit { position:absolute; inset:0; width:100%; height:100%; }
      .geometry-drawing>svg { width:100%; height:100%; pointer-events:none; display:block; }
      .geometry-hit { touch-action:none; user-select:none; cursor:crosshair; }
      .geometry-message { font-size:13px; color:var(--secondary-text-color,#666); }
      .geometry-inspector { border-left:1px solid var(--divider-color,#ddd); padding:12px; overflow:auto; min-width:0; }
      .geometry-inspector>div { display:flex; flex-direction:column; gap:8px; margin-bottom:12px; }
      .geometry-inspector label { display:flex; flex-direction:column; gap:4px; font-size:12px; }
      .geometry-inspector input:not([type=checkbox]),.geometry-inspector select { box-sizing:border-box; width:100%; padding:7px; background:var(--secondary-background-color,#eee); color:inherit; border:1px solid var(--divider-color,#aaa); border-radius:4px; }
      .geometry-inspector label:has(input[type=checkbox]) { flex-direction:row; align-items:center; }
      @media(max-width:700px) { .geometry-editor-body { grid-template-columns:1fr; display:block; } .geometry-inspector { border-left:0; border-top:1px solid var(--divider-color,#ddd); } .geometry-inspector>div { display:flex; flex-wrap:wrap; flex-direction:row; } .geometry-inspector label { min-width:130px; flex:1; } }
      .section {
        border: 1px solid var(--divider-color, rgba(0,0,0,0.12));
        border-radius: 8px; overflow: hidden;
      }
      .section-header {
        padding: 12px 16px; background: var(--secondary-background-color, #fafafa);
        cursor: pointer; display: flex; align-items: center;
        justify-content: space-between; user-select: none;
      }
      .section-header h3 { margin: 0; font-size: 14px; font-weight: 600; color: var(--primary-text-color, #212121); }
      .section-header .chevron {
        transition: transform 200ms ease; color: var(--secondary-text-color, #727272); font-size: 12px;
      }
      .section.collapsed .section-header .chevron { transform: rotate(-90deg); }
      .section.collapsed .section-body { display: none; }
      .section-body { padding: 12px 16px; display: flex; flex-direction: column; gap: 12px; }

      .entity-list { display: flex; flex-direction: column; gap: 4px; }
      .entity-item {
        border: 1px solid var(--divider-color, rgba(0,0,0,0.08));
        border-radius: 8px; overflow: hidden;
      }
      .entity-item.expanded { border-color: var(--primary-color, #03a9f4); }
      .entity-main {
        display: flex; align-items: center; gap: 8px; padding: 6px 8px 6px 12px;
        background: var(--secondary-background-color, #f5f5f5);
        cursor: pointer;
      }
      .entity-main ha-icon {
        color: var(--secondary-text-color, #727272); --mdc-icon-size: 20px; flex-shrink: 0;
      }
      .entity-main .entity-info { flex: 1; min-width: 0; }
      .entity-main .entity-name {
        font-size: 13px; color: var(--primary-text-color, #212121);
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: block;
      }
      .entity-main .entity-id {
        font-size: 10px; color: var(--secondary-text-color, #727272);
        font-family: monospace; white-space: nowrap; overflow: hidden;
        text-overflow: ellipsis; display: block;
      }
      .entity-btn {
        color: var(--secondary-text-color, #727272); cursor: pointer;
        border: none; background: none; padding: 4px; border-radius: 50%;
        display: flex; align-items: center; justify-content: center;
        min-width: 28px; min-height: 28px; font-size: 14px; flex-shrink: 0;
      }
      .entity-btn:hover { background: rgba(0,0,0,0.06); }
      .entity-btn.remove:hover { color: var(--error-color, #db4437); background: rgba(219,68,55,0.1); }
      .entity-btn.expand { font-size: 10px; transition: transform 200ms; }
      .entity-item.expanded .entity-btn.expand { transform: rotate(180deg); }

      .entity-overrides {
        padding: 10px 12px; display: none; flex-direction: column; gap: 10px;
        border-top: 1px solid var(--divider-color, rgba(0,0,0,0.08));
        background: var(--card-background-color, #fff);
      }
      .entity-item.expanded .entity-overrides { display: flex; }
      .entity-overrides .override-row {
        display: flex; align-items: center; gap: 8px;
      }
      .entity-overrides .override-row label {
        font-size: 12px; color: var(--secondary-text-color, #727272);
        min-width: 70px; flex-shrink: 0;
      }
      .entity-overrides .override-row input {
        flex: 1; padding: 5px 8px; border: 1px solid var(--divider-color, rgba(0,0,0,0.12));
        border-radius: 4px; font-size: 13px; color: var(--primary-text-color, #212121);
        background: var(--card-background-color, #fff); box-sizing: border-box; outline: none;
        min-width: 0;
      }
      .entity-overrides .override-row input:focus { border-color: var(--primary-color, #03a9f4); }
      .entity-overrides .override-row select {
        flex: 1; padding: 5px 8px; border: 1px solid var(--divider-color, rgba(0,0,0,0.12));
        border-radius: 4px; font-size: 13px; color: var(--primary-text-color, #212121);
        background: var(--card-background-color, #fff); box-sizing: border-box; outline: none;
        min-width: 0;
      }
      .entity-overrides .override-row select:focus { border-color: var(--primary-color, #03a9f4); }
      .entity-overrides .override-switch {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
      }
      .entity-overrides .override-switch label { min-width: unset; flex: 1; }
      .color-preview {
        width: 24px; height: 24px; border-radius: 4px; flex-shrink: 0;
        border: 1px solid var(--divider-color, rgba(0,0,0,0.12));
      }

      .add-entity-row { padding-top: 4px; }
      .add-entity-row ha-entity-picker {
        width: 100%; display: block;
      }
      .empty-entities {
        text-align: center; padding: 20px 16px;
        color: var(--secondary-text-color, #727272); font-size: 13px; line-height: 1.5;
      }

      .option-row {
        display: flex; align-items: center; justify-content: space-between;
        min-height: 40px; gap: 16px;
      }
      .option-row .label { font-size: 14px; color: var(--primary-text-color, #212121); flex: 1; }
      .option-row .sublabel { font-size: 12px; color: var(--secondary-text-color, #727272); margin-top: 2px; }
      .input-row { display: flex; flex-direction: column; gap: 4px; }
      .input-row label { font-size: 12px; font-weight: 500; color: var(--secondary-text-color, #727272); }
      .input-row input[type="number"],
      .input-row input[type="text"],
      .input-row input[type="url"],
      .input-row input[type="color"] {
        width: 100%; padding: 8px 12px;
        border: 1px solid var(--divider-color, rgba(0,0,0,0.12));
        border-radius: 6px; font-size: 14px; color: var(--primary-text-color, #212121);
        background: var(--card-background-color, #fff); box-sizing: border-box;
        outline: none; transition: border-color 150ms ease;
      }
      .input-row input:focus { border-color: var(--primary-color, #03a9f4); }
      .input-row select {
        width: 100%; padding: 8px 12px;
        border: 1px solid var(--divider-color, rgba(0,0,0,0.12));
        border-radius: 6px; font-size: 14px; color: var(--primary-text-color, #212121);
        background: var(--card-background-color, #fff); box-sizing: border-box;
        outline: none; cursor: pointer;
      }
      .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
      .three-col { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 12px; }
      .slider-row { display: flex; align-items: center; gap: 12px; }
      .slider-row input[type="range"] {
        flex: 1; -webkit-appearance: none; appearance: none; height: 6px;
        background: var(--divider-color, rgba(0,0,0,0.12)); border-radius: 3px; cursor: pointer;
      }
      .slider-row input[type="range"]::-webkit-slider-thumb {
        -webkit-appearance: none; width: 18px; height: 18px; border-radius: 50%;
        background: var(--primary-color, #03a9f4); cursor: pointer;
      }
      .slider-row input[type="range"]::-moz-range-thumb {
        width: 18px; height: 18px; border-radius: 50%;
        background: var(--primary-color, #03a9f4); cursor: pointer; border: none;
      }
      .slider-value {
        font-size: 13px; color: var(--secondary-text-color, #727272);
        min-width: 44px; text-align: right; font-variant-numeric: tabular-nums;
      }
      ha-switch { --mdc-theme-secondary: var(--primary-color, #03a9f4); }
      #cfgBgImageContainer ha-picture-upload { display: block; width: 100%; }

      .edit-positions-banner {
        padding: 10px 14px; border-radius: 8px;
        background: color-mix(in srgb, var(--primary-color, #03a9f4) 12%, transparent);
        border: 1px solid color-mix(in srgb, var(--primary-color, #03a9f4) 30%, transparent);
        font-size: 12px; color: var(--primary-text-color, #212121); line-height: 1.5;
      }

      .action-btn {
        padding: 8px 14px; border-radius: 6px; cursor: pointer; font-size: 13px; font-weight: 500;
        border: 1px solid var(--divider-color, rgba(0,0,0,0.12));
        background: var(--secondary-background-color, #fafafa);
        color: var(--primary-text-color, #212121);
        transition: background 150ms ease;
      }
      .action-btn:hover { background: var(--divider-color, rgba(0,0,0,0.06)); }
      .action-btn:disabled { opacity: 0.4; cursor: default; pointer-events: none; }

      .undo-redo-row { display: flex; gap: 8px; }
      .undo-redo-row .action-btn { flex: 1; text-align: center; }

      .color-input-row {
        display: flex; align-items: center; gap: 8px;
      }
      .color-input-row input[type="color"] {
        width: 36px; height: 36px; padding: 2px; border-radius: 6px; cursor: pointer;
        flex-shrink: 0;
      }
      .color-input-row input[type="text"] {
        flex: 1; padding: 8px 12px;
        border: 1px solid var(--divider-color, rgba(0,0,0,0.12));
        border-radius: 6px; font-size: 14px; color: var(--primary-text-color, #212121);
        background: var(--card-background-color, #fff); box-sizing: border-box;
        outline: none; font-family: monospace;
      }

      .color-presets-list {
        display: flex; flex-wrap: wrap; gap: 6px; align-items: center;
      }
      .color-preset-chip {
        width: 28px; height: 28px; border-radius: 6px; cursor: pointer;
        border: 1px solid var(--divider-color, rgba(0,0,0,0.12));
        position: relative; display: flex; align-items: center; justify-content: center;
      }
      .color-preset-chip:hover { opacity: 0.8; }
      .color-preset-chip .remove-preset {
        display: none; position: absolute; inset: 0; background: rgba(0,0,0,0.5);
        border-radius: 6px; color: white; font-size: 14px;
        align-items: center; justify-content: center;
      }
      .color-preset-chip:hover .remove-preset { display: flex; }
      .add-preset-btn {
        width: 28px; height: 28px; border-radius: 6px; cursor: pointer;
        border: 1px dashed var(--divider-color, rgba(0,0,0,0.3));
        background: transparent; color: var(--secondary-text-color, #727272);
        display: flex; align-items: center; justify-content: center; font-size: 16px;
      }
      .add-preset-btn:hover { border-color: var(--primary-color, #03a9f4); color: var(--primary-color, #03a9f4); }

      .effect-presets-list {
        display: flex; flex-direction: column; gap: 6px;
      }
      .effect-preset-block {
        border: 1px solid var(--divider-color, rgba(0,0,0,0.12));
        border-radius: 6px; background: var(--secondary-background-color, #f5f5f5);
        overflow: hidden;
      }
      .effect-preset-row {
        display: flex; align-items: center; gap: 8px;
        padding: 6px 8px;
      }
      .effect-lights-row {
        display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px;
        padding: 4px 8px; border-top: 1px solid var(--divider-color, rgba(0,0,0,0.06));
      }
      .effect-lights-label {
        font-size: 11px; color: var(--secondary-text-color, #727272); margin-right: 2px;
      }
      .effect-light-check {
        display: flex; align-items: center; gap: 3px; font-size: 11px;
        color: var(--primary-text-color, #212121); cursor: pointer; white-space: nowrap;
      }
      .effect-light-check input { margin: 0; cursor: pointer; }
      .effect-lights-hint {
        font-size: 11px; color: var(--secondary-text-color, #727272); font-style: italic;
      }
      .effect-filter-row {
        display: flex; align-items: center; flex-wrap: wrap; gap: 4px 6px;
        padding: 4px 8px; border-top: 1px solid var(--divider-color, rgba(0,0,0,0.06));
      }
      .effect-filter-label {
        font-size: 11px; color: var(--secondary-text-color, #727272); margin-right: 2px;
      }
      .effect-filter-select {
        padding: 2px 4px; border-radius: 4px; font-size: 11px;
        border: 1px solid var(--divider-color, rgba(0,0,0,0.12));
        background: var(--card-background-color, #fff); color: var(--primary-text-color, #212121);
      }
      .effect-preset-row input[type="text"] {
        flex: 1; min-width: 0; padding: 4px 8px; border: 1px solid var(--divider-color, rgba(0,0,0,0.12));
        border-radius: 4px; font-size: 13px; box-sizing: border-box;
        background: var(--card-background-color, #fff); color: var(--primary-text-color, #212121);
      }
      .effect-preset-row .effect-icon-label {
        font-size: 12px; color: var(--secondary-text-color, #727272); white-space: nowrap;
      }
      .effect-preset-row .remove-effect-preset {
        width: 24px; height: 24px; border: none; background: transparent; cursor: pointer;
        color: var(--secondary-text-color, #727272); font-size: 16px; border-radius: 4px;
        display: flex; align-items: center; justify-content: center; flex-shrink: 0;
      }
      .effect-preset-row .remove-effect-preset:hover {
        background: rgba(255,0,0,0.1); color: var(--error-color, #db4437);
      }
      .per-light-entity-group {
        padding: 8px; border: 1px solid var(--divider-color, rgba(0,0,0,0.12));
        border-radius: 8px; background: var(--secondary-background-color, #f5f5f5);
      }
      .per-light-entity-group + .per-light-entity-group { margin-top: 8px; }

      /* Canvas element editor styles */
      .ce-list { display: flex; flex-direction: column; gap: 4px; }
      .ce-item {
        border: 1px solid var(--divider-color, rgba(0,0,0,0.08));
        border-radius: 8px; overflow: hidden;
      }
      .ce-item.expanded { border-color: var(--primary-color, #03a9f4); }
      .ce-main {
        display: flex; align-items: center; gap: 8px; padding: 6px 8px 6px 12px;
        background: var(--secondary-background-color, #f5f5f5); cursor: pointer;
      }
      .ce-main ha-icon {
        color: var(--secondary-text-color, #727272); --mdc-icon-size: 20px; flex-shrink: 0;
      }
      .ce-main .ce-info { flex: 1; min-width: 0; }
      .ce-main .ce-name {
        font-size: 13px; color: var(--primary-text-color, #212121);
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: block;
      }
      .ce-main .ce-type-badge {
        font-size: 10px; color: var(--secondary-text-color, #727272);
        text-transform: uppercase; letter-spacing: 0.5px; font-weight: 600;
      }
      .ce-settings {
        padding: 10px 12px; display: none; flex-direction: column; gap: 10px;
        border-top: 1px solid var(--divider-color, rgba(0,0,0,0.08));
        background: var(--card-background-color, #fff);
      }
      .ce-item.expanded .ce-settings { display: flex; }
      .ce-item.expanded .entity-btn.expand { transform: rotate(180deg); }
      .ce-settings ha-entity-picker {
        flex: 1; min-width: 0; display: block;
      }
      .ce-settings .override-row {
        display: flex; align-items: center; gap: 8px;
      }
      .ce-settings .override-row label {
        font-size: 12px; color: var(--secondary-text-color, #727272);
        min-width: 70px; flex-shrink: 0;
      }
      .ce-settings .override-row input,
      .ce-settings .override-row select {
        flex: 1; padding: 5px 8px; border: 1px solid var(--divider-color, rgba(0,0,0,0.12));
        border-radius: 4px; font-size: 13px; color: var(--primary-text-color, #212121);
        background: var(--card-background-color, #fff); box-sizing: border-box; outline: none;
        min-width: 0;
      }
      .ce-settings .override-row input:focus,
      .ce-settings .override-row select:focus { border-color: var(--primary-color, #03a9f4); }
      .ce-settings .ce-section-label {
        font-size: 11px; font-weight: 600; color: var(--secondary-text-color, #727272);
        text-transform: uppercase; letter-spacing: 0.5px; margin-top: 4px;
        padding-bottom: 2px; border-bottom: 1px solid var(--divider-color, rgba(0,0,0,0.06));
      }
      .add-ce-row { display: flex; gap: 6px; }
      .add-ce-btn {
        flex: 1; padding: 8px 12px; border-radius: 6px; cursor: pointer;
        font-size: 12px; font-weight: 500; text-align: center;
        border: 1px dashed var(--divider-color, rgba(0,0,0,0.2));
        background: transparent; color: var(--primary-text-color, #212121);
        transition: border-color 150ms ease, background 150ms ease;
      }
      .add-ce-btn:hover {
        border-color: var(--primary-color, #03a9f4);
        background: color-mix(in srgb, var(--primary-color, #03a9f4) 6%, transparent);
      }

      /* Wall list styles */
      .wall-list { display: flex; flex-direction: column; gap: 4px; }
      .wall-item {
        border: 1px solid var(--divider-color, rgba(0,0,0,0.08));
        border-radius: 8px; overflow: hidden;
      }
      .wall-main {
        display: flex; align-items: center; gap: 8px; padding: 6px 8px 6px 12px;
        background: var(--secondary-background-color, #f5f5f5);
      }
      .wall-type {
        font-size: 10px; font-weight: 600; text-transform: uppercase;
        letter-spacing: 0.5px; color: var(--secondary-text-color, #727272);
        min-width: 30px;
      }
      .wall-summary {
        flex: 1; font-size: 12px; font-family: monospace;
        color: var(--primary-text-color, #212121);
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .wall-fields {
        padding: 8px 12px; display: flex; flex-direction: column; gap: 8px;
        border-top: 1px solid var(--divider-color, rgba(0,0,0,0.08));
        background: var(--card-background-color, #fff);
      }
      .wall-fields .override-row {
        display: flex; align-items: center; gap: 8px;
      }
      .wall-fields .override-row label {
        font-size: 12px; color: var(--secondary-text-color, #727272);
        min-width: 50px; flex-shrink: 0;
      }
      .wall-fields .override-row input {
        flex: 1; padding: 5px 8px; border: 1px solid var(--divider-color, rgba(0,0,0,0.12));
        border-radius: 4px; font-size: 13px; color: var(--primary-text-color, #212121);
        background: var(--card-background-color, #fff); box-sizing: border-box; outline: none;
        min-width: 0;
      }
      .wall-fields .override-row input:focus { border-color: var(--primary-color, #03a9f4); }

      /* Custom CSS textarea */
      .custom-css-textarea {
        width: 100%; padding: 8px 12px;
        border: 1px solid var(--divider-color, rgba(0,0,0,0.12));
        border-radius: 6px; font-size: 13px; font-family: monospace;
        color: var(--primary-text-color, #212121);
        background: var(--card-background-color, #fff);
        box-sizing: border-box; outline: none; resize: vertical; min-height: 80px;
        transition: border-color 150ms ease; line-height: 1.5;
      }
      .custom-css-textarea:focus { border-color: var(--primary-color, #03a9f4); }

      /* Glow override subsection in entity settings */
      .entity-overrides .override-subsection {
        font-size: 11px; font-weight: 600; color: var(--secondary-text-color, #727272);
        text-transform: uppercase; letter-spacing: 0.5px; margin-top: 6px;
        padding-bottom: 2px; border-bottom: 1px solid var(--divider-color, rgba(0,0,0,0.06));
      }
    `;
  }

  _renderEntityItem(entity, index) {
    const isExpanded = this._expandedEntity === entity;
    const name = this._getEntityName(entity);
    const icon = this._getDomainIcon(entity);

    const labelOverride = (this._config.label_overrides && this._config.label_overrides[entity]) || '';
    const sizeOverride = (this._config.size_overrides && this._config.size_overrides[entity]) || '';
    const colorOverride = this._config.color_overrides && this._config.color_overrides[entity];
    const colorOn = typeof colorOverride === 'string' ? colorOverride : (colorOverride && (colorOverride.state_on || colorOverride.on) ? (colorOverride.state_on || colorOverride.on) : '');
    const colorOff = typeof colorOverride === 'object' && colorOverride ? (colorOverride.state_off || colorOverride.off || '') : '';
    const iconOnlyOverride = this._config.icon_only_overrides && this._config.icon_only_overrides[entity];
    const iconOnlyChecked = iconOnlyOverride !== undefined ? iconOnlyOverride : false;
    const hasIconOnlyOverride = iconOnlyOverride !== undefined;
    const rotationOverride = (this._config.icon_rotation_overrides && this._config.icon_rotation_overrides[entity] !== undefined) ? this._config.icon_rotation_overrides[entity] : '';
    const mirrorOverride = (this._config.icon_mirror_overrides && this._config.icon_mirror_overrides[entity]) || '';
    const glowOverride = (this._config.glow_overrides && this._config.glow_overrides[entity]) || {};
    const glowOverrideEnabled = glowOverride.enabled === true;
    const glowOverrideShape = glowOverride.shape || '';
    const glowOverrideDirection = glowOverride.direction != null ? glowOverride.direction : '';
    const glowOverrideIntensity = glowOverride.intensity != null ? glowOverride.intensity : '';
    const styleOverride = (this._config.style_overrides && this._config.style_overrides[entity]) || '';

    return `
      <div class="entity-item ${isExpanded ? 'expanded' : ''}" data-entity="${this._esc(entity)}" data-index="${index}">
        <div class="entity-main">
          <ha-icon icon="${this._esc(icon)}"></ha-icon>
          <div class="entity-info">
            <span class="entity-name" data-entity="${entity}">${this._esc(name)}</span>
            <span class="entity-id">${entity}</span>
          </div>
          <button class="entity-btn expand" data-index="${index}" title="Entity settings">&#9660;</button>
          <button class="entity-btn remove" data-index="${index}" title="Remove">&times;</button>
        </div>
        <div class="entity-overrides">
          <div class="override-row">
            <label>Label</label>
            <input type="text" data-entity="${entity}" data-key="label" value="${this._esc(labelOverride)}" placeholder="Auto">
          </div>
          <div class="override-row">
            <label>Size (px)</label>
            <input type="number" data-entity="${entity}" data-key="size" value="${sizeOverride}" placeholder="${this._config.light_size || 56}" min="16" max="200">
          </div>
          <div class="override-row">
            <label>Color (on)</label>
            <input type="text" data-entity="${entity}" data-key="color_on" value="${this._esc(colorOn)}" placeholder="#hex or empty">
            <div class="color-preview" data-entity="${entity}" data-state="on" style="background:${colorOn || 'transparent'};"></div>
          </div>
          <div class="override-row">
            <label>Color (off)</label>
            <input type="text" data-entity="${entity}" data-key="color_off" value="${this._esc(colorOff)}" placeholder="#hex or empty">
            <div class="color-preview" data-entity="${entity}" data-state="off" style="background:${colorOff || 'transparent'};"></div>
          </div>
          <div class="override-row">
            <label>Rotation (°)</label>
            <input type="number" data-entity="${entity}" data-key="icon_rotation" value="${rotationOverride}" placeholder="Global (${this._config.icon_rotation || 0})" min="0" max="360" step="1">
          </div>
          <div class="override-row">
            <label>Mirror</label>
            <select data-entity="${entity}" data-key="icon_mirror">
              <option value=""${mirrorOverride === '' ? ' selected' : ''}>Global (${this._config.icon_mirror || 'none'})</option>
              <option value="none"${mirrorOverride === 'none' ? ' selected' : ''}>None</option>
              <option value="horizontal"${mirrorOverride === 'horizontal' ? ' selected' : ''}>Horizontal</option>
              <option value="vertical"${mirrorOverride === 'vertical' ? ' selected' : ''}>Vertical</option>
              <option value="both"${mirrorOverride === 'both' ? ' selected' : ''}>Both</option>
            </select>
          </div>
          <div class="override-switch">
            <label>Icon-only override</label>
            <select data-entity="${this._esc(entity)}" data-inherit-key="icon_only_overrides"><option value="" ${!hasIconOnlyOverride?'selected':''}>Inherit</option><option value="true" ${hasIconOnlyOverride&&iconOnlyChecked?'selected':''}>On</option><option value="false" ${hasIconOnlyOverride&&!iconOnlyChecked?'selected':''}>Off</option></select>
          </div>
          <div class="override-switch"><label>Exclude from group selection</label><input type="checkbox" data-group-exclude="${this._esc(entity)}" ${(this._config.group_selection_exclusions||[]).includes(entity)?'checked':''}></div>
          <div class="override-subsection">Glow Override</div>
          <div class="override-switch">
            <label>Enable glow</label>
            <select data-entity="${this._esc(entity)}" data-glow-field="enabled"><option value="" ${glowOverride.enabled==null?'selected':''}>Inherit</option><option value="true" ${glowOverrideEnabled?'selected':''}>On</option><option value="false" ${glowOverride.enabled===false?'selected':''}>Off</option></select>
          </div>
          <div class="override-row">
            <label>Shape</label>
            <select data-entity="${entity}" data-key="glowShape">
              <option value=""${!glowOverrideShape ? ' selected' : ''}>Global (${(this._config.glow && this._config.glow.shape) || 'cone'})</option>
              <option value="cone"${glowOverrideShape === 'cone' ? ' selected' : ''}>Cone</option>
              <option value="semicone"${glowOverrideShape === 'semicone' ? ' selected' : ''}>Semicone</option>
              <option value="round"${glowOverrideShape === 'round' ? ' selected' : ''}>Round</option>
              <option value="oval"${glowOverrideShape === 'oval' ? ' selected' : ''}>Oval</option>
              <option value="beam"${glowOverrideShape === 'beam' ? ' selected' : ''}>Beam</option>
              <option value="spotlight"${glowOverrideShape === 'spotlight' ? ' selected' : ''}>Spotlight</option>
              <option value="bar"${glowOverrideShape === 'bar' ? ' selected' : ''}>Bar</option>
              <option value="custom"${glowOverrideShape === 'custom' ? ' selected' : ''}>Custom</option>
            </select>
          </div>
          <div class="override-row" data-entity="${entity}" data-key="glowCustomShapeRow" style="display:${glowOverrideShape === 'custom' ? 'flex' : 'none'};">
            <label>Custom Shape</label>
            <textarea data-entity="${entity}" data-key="glowCustomShape" class="custom-css-textarea" rows="3" placeholder="angle, radius&#10;0, 1&#10;90, 0.6&#10;180, 1">${glowOverride.custom_shape ? glowOverride.custom_shape.map(p => p[0] + ', ' + p[1]).join('\n') : ''}</textarea>
          </div>
          <div class="override-row">
            <label>Direction (°)</label>
            <input type="number" data-entity="${entity}" data-key="glowDirection" value="${glowOverrideDirection}" placeholder="Global (${(this._config.glow && this._config.glow.direction) || 0})" min="0" max="360" step="5">
          </div>
          <div class="override-row">
            <label>Intensity</label>
            <input type="number" data-entity="${entity}" data-key="glowIntensity" value="${glowOverrideIntensity}" placeholder="Global" min="0" max="1" step="0.05">
          </div>
          <details class="advanced-fields"><summary>Advanced glow overrides</summary>
            ${[['width','Width (px or %)'],['length','Length (px or %)'],['blur','Blur (px)'],['offset_x','X offset (px)'],['offset_y','Y offset (px)'],['spread','Spread'],['start_width','Start width (0–1)'],['edge_softness','Edge softness (0–1)'],['color','Color']].map(([key,label])=>'<div class="override-row"><label>'+label+'</label><input type="text" data-entity="'+this._esc(entity)+'" data-glow-field="'+key+'" value="'+this._esc(glowOverride[key]??'')+'" placeholder="Inherit"></div>').join('')}
            <div class="override-row"><label>Falloff</label><select data-entity="${this._esc(entity)}" data-glow-field="falloff"><option value="">Inherit</option>${SpatialLightColorCard.GLOW_FALLOFFS.map(v=>'<option '+(glowOverride.falloff===v?'selected ':'')+'value="'+v+'">'+v+'</option>').join('')}</select></div>
            <div class="override-row"><label>Scale with brightness</label><select data-entity="${this._esc(entity)}" data-glow-field="scale_with_brightness"><option value="" ${glowOverride.scale_with_brightness==null?'selected':''}>Inherit</option><option value="true" ${glowOverride.scale_with_brightness===true?'selected':''}>On</option><option value="false" ${glowOverride.scale_with_brightness===false?'selected':''}>Off</option></select></div>
            <div class="override-row"><label>Gradient stops</label><textarea data-entity="${this._esc(entity)}" data-glow-field="gradient_stops" rows="3" placeholder="Inherit · position %, opacity (0–1)">${this._esc((glowOverride.gradient_stops||[]).map(p=>p.join(', ')).join('\n'))}</textarea></div>
          </details>
          <div class="override-subsection">Style Override</div>
          <div class="override-row">
            <label>Custom CSS</label>
            <input type="text" data-entity="${entity}" data-key="styleOverride" value="${this._esc(styleOverride)}" placeholder="e.g. filter: blur(2px);">
          </div>
        </div>
      </div>
    `;
  }

  _renderWallItem(wall, index) {
    const isArray = Array.isArray(wall);
    const isBox = !isArray && wall && typeof wall === 'object' &&
      wall.x != null && wall.y != null && wall.width != null && wall.height != null;
    const typeLabel = isBox ? 'Box' : 'Line';

    // Coerce every interpolated value to a finite number (or 0). The raw config
    // could contain anything — strings, HTML, etc. — and these values are
    // interpolated into both attribute values and inline text.
    const num = (v) => {
      const n = typeof v === 'number' ? v : parseFloat(v);
      return Number.isFinite(n) ? n : 0;
    };

    let summary, vals;
    if (isArray) {
      vals = { x1: num(wall[0]), y1: num(wall[1]), x2: num(wall[2]), y2: num(wall[3]) };
      summary = `(${vals.x1}, ${vals.y1}) → (${vals.x2}, ${vals.y2})`;
    } else if (isBox) {
      vals = { x: num(wall.x), y: num(wall.y), width: num(wall.width), height: num(wall.height) };
      summary = `x:${vals.x} y:${vals.y} ${vals.width}×${vals.height}`;
    } else {
      vals = { x1: num(wall && wall.x1), y1: num(wall && wall.y1), x2: num(wall && wall.x2), y2: num(wall && wall.y2) };
      summary = `(${vals.x1}, ${vals.y1}) → (${vals.x2}, ${vals.y2})`;
    }

    return `
      <div class="wall-item" data-wall-index="${index}">
        <div class="wall-main">
          <span class="wall-type">${typeLabel}</span>
          <span class="wall-summary">${summary}</span>
          <button class="entity-btn remove" data-wall-index="${index}" title="Remove">&times;</button>
        </div>
        <div class="wall-fields">
          ${isBox ? `
            <div class="two-col">
              <div class="override-row"><label>X (%)</label><input type="number" data-wall-index="${index}" data-wall-key="x" value="${vals.x}" step="1"></div>
              <div class="override-row"><label>Y (%)</label><input type="number" data-wall-index="${index}" data-wall-key="y" value="${vals.y}" step="1"></div>
            </div>
            <div class="two-col">
              <div class="override-row"><label>Width</label><input type="number" data-wall-index="${index}" data-wall-key="width" value="${vals.width}" step="1"></div>
              <div class="override-row"><label>Height</label><input type="number" data-wall-index="${index}" data-wall-key="height" value="${vals.height}" step="1"></div>
            </div>
          ` : `
            <div class="two-col">
              <div class="override-row"><label>X1 (%)</label><input type="number" data-wall-index="${index}" data-wall-key="x1" value="${vals.x1}" step="1"></div>
              <div class="override-row"><label>Y1 (%)</label><input type="number" data-wall-index="${index}" data-wall-key="y1" value="${vals.y1}" step="1"></div>
            </div>
            <div class="two-col">
              <div class="override-row"><label>X2 (%)</label><input type="number" data-wall-index="${index}" data-wall-key="x2" value="${vals.x2}" step="1"></div>
              <div class="override-row"><label>Y2 (%)</label><input type="number" data-wall-index="${index}" data-wall-key="y2" value="${vals.y2}" step="1"></div>
            </div>
          `}
        </div>
      </div>
    `;
  }

  _renderCanvasElementItem(el, index) {
    const isExpanded = this._expandedCanvasElement === el.id;
    const typeIcons = { link: 'mdi:link', sensor: 'mdi:eye', template: 'mdi:code-braces' };
    const icon = el.icon || typeIcons[el.type] || 'mdi:shape';
    const name = el.label || el.entity || el.id;
    const s = el.style || {};

    // Build action option HTML helper
    const actionSelect = (key, action) => {
      const a = action || { action: 'none' };
      return `
        <div class="override-row">
          <label>${key === 'tap_action' ? 'Tap' : key === 'hold_action' ? 'Hold' : 'Double-tap'}</label>
          <select data-ce-index="${index}" data-ce-key="${key}.action">
            <option value="none"${a.action === 'none' ? ' selected' : ''}>None</option>
            <option value="navigate"${a.action === 'navigate' ? ' selected' : ''}>Navigate</option>
            <option value="url"${a.action === 'url' ? ' selected' : ''}>URL</option>
            <option value="more-info"${a.action === 'more-info' ? ' selected' : ''}>More Info</option>
            <option value="call-service"${a.action === 'call-service' ? ' selected' : ''}>Call Service</option>
            <option value="toggle"${a.action === 'toggle' ? ' selected' : ''}>Toggle</option>
          </select>
        </div>
        ${a.action === 'navigate' ? `<div class="override-row"><label>Path</label><input type="text" data-ce-index="${index}" data-ce-key="${key}.navigation_path" value="${this._esc(a.navigation_path || '')}" placeholder="/lovelace/0"></div>` : ''}
        ${a.action === 'url' ? `<div class="override-row"><label>URL</label><input type="text" data-ce-index="${index}" data-ce-key="${key}.url_path" value="${this._esc(a.url_path || '')}" placeholder="https://..."></div>` : ''}
        ${a.action === 'more-info' || a.action === 'toggle' ? `<div class="override-row"><label>Entity</label><ha-entity-picker class="ce-entity-picker" data-ce-index="${index}" data-ce-key="${key}.entity" data-no-domain-filter allow-custom-entity></ha-entity-picker></div>` : ''}
        ${a.action === 'call-service' ? `<div class="override-row"><label>Service</label><input type="text" data-ce-index="${index}" data-ce-key="${key}.service" value="${this._esc(a.service || '')}" placeholder="light.turn_on"></div><div class="override-row"><label>Service data (JSON)</label><textarea class="custom-css-textarea" rows="3" data-ce-index="${index}" data-ce-json="${key}" placeholder="{}">${this._esc(a.service_data||a.data?JSON.stringify(a.service_data||a.data,null,2):'')}</textarea></div>` : ''}
      `;
    };

    return `
      <div class="ce-item ${isExpanded ? 'expanded' : ''}" data-ce-id="${this._esc(el.id)}" data-ce-index="${index}">
        <div class="ce-main">
          <ha-icon icon="${this._esc(icon)}"></ha-icon>
          <div class="ce-info">
            <span class="ce-name">${this._esc(name)}</span>
            <span class="ce-type-badge">${el.type}</span>
          </div>
          <button class="entity-btn expand" data-ce-index="${index}" title="Settings">&#9660;</button>
          <button class="entity-btn remove" data-ce-index="${index}" title="Remove">&times;</button>
        </div>
        <div class="ce-settings">
          ${el.type === 'link' ? `
            <div class="override-row">
              <label>Icon</label>
              <input type="text" data-ce-index="${index}" data-ce-key="icon" value="${this._esc(el.icon || '')}" placeholder="mdi:link">
            </div>
            <div class="override-row">
              <label>Label</label>
              <input type="text" data-ce-index="${index}" data-ce-key="label" value="${this._esc(el.label || '')}" placeholder="Optional">
            </div>
            <div class="override-row">
              <label>Size (px)</label>
              <input type="number" data-ce-index="${index}" data-ce-key="size" value="${el.size || 40}" min="20" max="100">
            </div>
          ` : ''}
          ${el.type === 'sensor' ? `
            <div class="override-row">
              <label>Entity</label>
              <ha-entity-picker class="ce-entity-picker" data-ce-index="${index}" data-ce-key="entity" data-no-domain-filter allow-custom-entity></ha-entity-picker>
            </div>
            <div class="override-row">
              <label>Label</label>
              <input type="text" data-ce-index="${index}" data-ce-key="label" value="${this._esc(el.label || '')}" placeholder="Auto (friendly name)">
            </div>
            <div class="override-row">
              <label>Prefix</label>
              <input type="text" data-ce-index="${index}" data-ce-key="prefix" value="${this._esc(el.prefix || '')}" placeholder="None">
            </div>
            <div class="override-row">
              <label>Suffix</label>
              <input type="text" data-ce-index="${index}" data-ce-key="suffix" value="${this._esc(el.suffix != null ? el.suffix : '')}" placeholder="Auto (unit)">
            </div>
            <div class="override-row">
              <label>Show icon</label>
              <ha-switch class="ce-show-icon-switch" data-ce-index="${index}" ${el.show_icon !== false ? 'checked' : ''}></ha-switch>
            </div>
            <div class="override-row">
              <label>Icon</label>
              <input type="text" data-ce-index="${index}" data-ce-key="icon" value="${this._esc(el.icon || '')}" placeholder="Auto (entity icon)">
            </div>
          ` : ''}
          ${el.type === 'template' ? `
            <div class="override-row">
              <label>Template</label>
              <input type="text" data-ce-index="${index}" data-ce-key="content" value="${this._esc(el.content || '')}" placeholder="{{ states('sensor.xxx') }}">
            </div>
            <div class="override-row">
              <label>Label</label>
              <input type="text" data-ce-index="${index}" data-ce-key="label" value="${this._esc(el.label || '')}" placeholder="Optional">
            </div>
            <div class="override-row">
              <label>Icon</label>
              <input type="text" data-ce-index="${index}" data-ce-key="icon" value="${this._esc(el.icon || '')}" placeholder="None">
            </div>
          ` : ''}
          ${el.type === 'link' || el.type === 'sensor' ? `
          <div class="override-row">
            <label>Background</label>
            <ha-switch class="ce-bg-switch" data-ce-index="${index}" ${el.show_background !== false ? 'checked' : ''}></ha-switch>
          </div>` : ''}
          <div class="ce-section-label">Position</div>
          ${['x','y'].map(axis=>`<div class="override-row"><label>${axis.toUpperCase()} (%)</label><input type="number" min="0" max="100" step="any" data-ce-index="${index}" data-ce-key="position.${axis}" value="${this._esc(el.position?.[axis]??50)}"></div>`).join('')}
          <div class="ce-section-label">Style</div>
          <div class="override-row">
            <label>Color</label>
            <input type="text" data-ce-index="${index}" data-ce-key="style.color" value="${this._esc(s.color || '')}" placeholder="#ffffff">
            <div class="color-preview" style="background:${s.color || 'transparent'};"></div>
          </div>
          <div class="override-row">
            <label>Font size</label>
            <input type="number" data-ce-index="${index}" data-ce-key="style.font_size" value="${s.font_size || ''}" placeholder="14" min="8" max="72">
          </div>
          <div class="override-row">
            <label>Font weight</label>
            <select data-ce-index="${index}" data-ce-key="style.font_weight">
              <option value=""${!s.font_weight ? ' selected' : ''}>Default</option>
              <option value="normal"${s.font_weight === 'normal' ? ' selected' : ''}>Normal</option>
              <option value="bold"${s.font_weight === 'bold' ? ' selected' : ''}>Bold</option>
              <option value="300"${s.font_weight === '300' ? ' selected' : ''}>Light (300)</option>
              <option value="600"${s.font_weight === '600' ? ' selected' : ''}>Semi-bold (600)</option>
            </select>
          </div>
          <div class="override-row">
            <label>Opacity</label>
            <input type="number" data-ce-index="${index}" data-ce-key="style.opacity" value="${s.opacity != null ? s.opacity : ''}" placeholder="1.0" min="0" max="1" step="0.1">
          </div>
          <div class="override-row">
            <label>Background</label>
            <input type="text" data-ce-index="${index}" data-ce-key="style.background" value="${this._esc(s.background || '')}" placeholder="none">
          </div>
          <div class="override-row">
            <label>Border radius</label>
            <input type="text" data-ce-index="${index}" data-ce-key="style.border_radius" value="${this._esc(s.border_radius || '')}" placeholder="e.g. 8px">
          </div>
          <div class="override-row"><label>Text shadow</label><input type="text" data-ce-index="${index}" data-ce-key="style.text_shadow" value="${this._esc(s.text_shadow||'')}" placeholder="Default"></div>
          <div class="override-row"><label>Letter spacing</label><input type="text" data-ce-index="${index}" data-ce-key="style.letter_spacing" value="${this._esc(s.letter_spacing||'')}" placeholder="Default"></div>
          <div class="ce-section-label">Actions</div>
          ${actionSelect('tap_action', el.tap_action)}
          ${actionSelect('hold_action', el.hold_action)}
          ${actionSelect('double_tap_action', el.double_tap_action)}
        </div>
      </div>
    `;
  }

  _render() {
    const config = this._config;
    const entities = config.entities || [];
    const editPositions = this._editPositionsActive;
    const presets = Array.isArray(config.color_presets) ? config.color_presets : [];
    const canvasElements = Array.isArray(config.canvas_elements) ? config.canvas_elements : [];
    const glow = config.glow || {};
    const glowWalls = Array.isArray(config.glow_walls) ? config.glow_walls : [];
    const alSwitches = SpatialLightColorCard.findAdaptiveSwitches(this._hass);

    // Save section collapsed state before re-render
    if (this.shadowRoot.querySelector('.section')&&!this._settingsQuery) {
      this._collapsedSections = {};
      this.shadowRoot.querySelectorAll('.section[id]').forEach(s => {
        this._collapsedSections[s.id] = s.classList.contains('collapsed');
      });
    }

    // Clear reference since innerHTML will destroy it
    this._bgUploadEl = null;

    this.shadowRoot.innerHTML = `
      <style>${this._editorStyles()}</style>
      <div class="card-config">
        <label class="settings-search"><input type="search" id="settingsSearch" aria-label="Search card settings" placeholder="Search card settings…" value="${this._esc(this._settingsQuery||'')}"><small id="settingsSearchStatus" class="sublabel" role="status" hidden></small></label>
        <div class="section" id="section-setup">
          <div class="section-body setup-entry">
            <strong>${config.setup_pending?'Get started with Spatial Lights':'Your light layout'}</strong>
            <div class="sublabel">${config.setup_pending?'Choose a layout, select lights, and finish setup. No YAML needed.':(config.easy_floorplan_source?'Linked Easy Floorplan':entities.length+' entities configured · edit your existing layout or start a new one.')}</div>
            <button type="button" class="setup-primary" id="openSetupWizard">${config.setup_pending?'Start guided setup':'Layout setup wizard'}</button>
            ${config.setup_pending?'<button type="button" class="setup-secondary" id="skipSetupWizard">Configure manually instead</button>':config.easy_floorplan_source?'':'<div class="setup-entry-actions"><button type="button" class="add-ce-btn" id="quickPlaceLights">Place lights</button><button type="button" class="add-ce-btn" id="quickEditPlan">Edit floor plan</button></div>'}
          </div>
        </div>



        <div class="section collapsed" id="section-floor-geometry">
          <div class="section-header" data-section="floor-geometry"><h3>Floor geometry</h3><span class="chevron">&#9660;</span></div>
          <div class="section-body">
            ${config.easy_floorplan_source?'<div class="sublabel">This plan is linked. Edit the original Easy Floorplan card; saved changes appear here.</div>':'<button type="button" class="add-ce-btn" id="openGeometryEditor">Open visual geometry editor</button><div class="sublabel">Draw walls, doors and rooms, place furniture and lights. Changes apply together; the live card keeps its ordinary gestures.</div>'}
          </div>
        </div>

        <!-- Easy Floorplan import -->
        <div class="section collapsed" id="section-floorplan-import">
          <div class="section-header" data-section="floorplan-import"><h3>Import Easy Floorplan</h3><span class="chevron">&#9660;</span></div>
          <div class="section-body">
            <div class="sublabel">Import a 2D floor from an existing Easy Floorplan card. Replaces this card's layout, not the source dashboard.</div>
            <div class="input-row"><label for="efpDashboard">Dashboard URL path</label><input id="efpDashboard" type="text" placeholder="lovelace"><button id="efpLoadDashboard" class="add-ce-btn">Find cards</button></div>
            <div class="input-row"><label for="efpJson">Or paste Easy Floorplan card JSON</label><textarea id="efpJson" rows="3" placeholder="Configuration JSON"></textarea><button id="efpLoadJson" class="add-ce-btn">Read configuration</button></div>
            <div class="input-row"><label for="efpCard">Source card</label><select id="efpCard" disabled></select></div>
            <div class="input-row"><label for="efpFloor">Floor</label><select id="efpFloor" disabled></select></div>
            <div id="efpStatus" class="sublabel" role="status"></div>
            <button id="efpApply" class="add-ce-btn" disabled>Import and replace layout</button>
            ${config.floorplan_geometry?'<button id="efpRemove" class="add-ce-btn">Remove imported background (keep light positions)</button>':''}
          </div>
        </div>

        <!-- Entities Section -->
        <div class="section" id="section-entities">
          <div class="section-header" data-section="entities">
            <h3>Entities</h3>
            <span class="chevron">&#9660;</span>
          </div>
          <div class="section-body">
            ${entities.length === 0
              ? '<div class="empty-entities">No entities added yet.<br>Use the picker below to add lights, switches, or scenes.</div>'
              : `<div class="entity-list">${entities.map((e, i) => this._renderEntityItem(e, i)).join('')}</div>`
            }
            <div class="add-entity-row">
              <ha-entity-picker id="addEntityPicker" label="Add entity..."></ha-entity-picker>
            </div>
          </div>
        </div>

        <!-- Canvas Elements Section -->
        <div class="section${canvasElements.length === 0 ? ' collapsed' : ''}" id="section-canvas-elements">
          <div class="section-header" data-section="canvas-elements">
            <h3>Canvas Elements${canvasElements.length > 0 ? ` (${canvasElements.length})` : ''}</h3>
            <span class="chevron">&#9660;</span>
          </div>
          <div class="section-body">
            ${canvasElements.length > 0
              ? `<div class="ce-list">${canvasElements.map((el, i) => this._renderCanvasElementItem(el, i)).join('')}</div>`
              : '<div class="empty-entities">No canvas elements. Add links, sensors, or templates to display on the canvas.</div>'
            }
            <div class="add-ce-row">
              <button class="add-ce-btn" data-ce-type="link" title="Icon button with tap/hold actions">+ Link</button>
              <button class="add-ce-btn" data-ce-type="sensor" title="Live entity state display">+ Sensor</button>
              <button class="add-ce-btn" data-ce-type="template" title="HA template text">+ Template</button>
            </div>
          </div>
        </div>

        <!-- Positions Section -->
        <div class="section" id="section-positions">
          <div class="section-header" data-section="positions">
            <h3>Positions</h3>
            <span class="chevron">&#9660;</span>
          </div>
          <div class="section-body">
            <div class="option-row">
              <div>
                <div class="label">Edit Positions</div>
                <div class="sublabel">Drag entities on the card preview to reposition</div>
              </div>
              <ha-switch id="cfgEditPositions"></ha-switch>
            </div>
            ${editPositions ? `
              <div class="edit-positions-banner">Position editing is active. Drag lights and canvas elements on the card preview above to reposition them. Changes are saved automatically.</div>
              <div class="undo-redo-row">
                <button class="action-btn" id="undoPositionsBtn" disabled title="Undo (Ctrl+Z)">&#8592; Undo</button>
                <button class="action-btn" id="redoPositionsBtn" disabled title="Redo (Ctrl+Shift+Z)">Redo &#8594;</button>
              </div>
            ` : ''}
            <button class="action-btn" id="rearrangeBtn">Rearrange All in Grid</button>
            <button class="action-btn" id="snapToGridBtn">Snap All to Grid</button>
          </div>
        </div>

        <!-- General Section -->
        <div class="section" id="section-general">
          <div class="section-header" data-section="general">
            <h3>General</h3>
            <span class="chevron">&#9660;</span>
          </div>
          <div class="section-body">
            <div class="input-row">
              <label for="cfgTitle">Title</label>
              <input type="text" id="cfgTitle" placeholder="Optional card title">
            </div>
            <div class="two-col">
              <div class="input-row">
                <label for="cfgCanvasHeight">Canvas Height (px)</label>
                <input type="number" id="cfgCanvasHeight" min="100" max="2000" step="10">
              </div>
              <div class="input-row">
                <label for="cfgGridSize">Grid Size (px)</label>
                <input type="number" id="cfgGridSize" min="5" max="100" step="5">
              </div>
            </div>
            <div class="input-row">
              <label for="cfgAspectRatio">Aspect Ratio (optional, e.g. 16:9)</label>
              <input type="text" id="cfgAspectRatio" placeholder="Empty = fixed canvas height">
              <div class="sublabel">Keeps lights aligned with a floor-plan background at any card width. When set, Canvas Height is ignored.</div>
            </div>
            <div class="input-row">
              <label>Background Image</label>
              <div id="cfgBgImageContainer"></div>
            </div>
            <div id="bgSettingsGroup" style="display:flex;flex-direction:column;gap:12px;">
              <div class="option-row"><div><div class="label">Match background image aspect ratio</div><div class="sublabel">Keep the entire plan visible and aligned on every screen. An explicit aspect ratio takes precedence.</div></div><ha-switch id="cfgBgAutoAspect"></ha-switch></div>
              <div class="two-col">
                <div class="input-row">
                  <label for="cfgBgSize">Size</label>
                  <select id="cfgBgSize">
                    <option value="">Default (cover)</option>
                    <option value="cover">Cover</option>
                    <option value="contain">Contain</option>
                    <option value="auto">Auto</option>
                    <option value="100% 100%">Stretch (100% 100%)</option>
                  </select>
                </div>
                <div class="input-row">
                  <label for="cfgBgPosition">Position</label>
                  <select id="cfgBgPosition">
                    <option value="">Default (center)</option>
                    <option value="center">Center</option>
                    <option value="top">Top</option>
                    <option value="bottom">Bottom</option>
                    <option value="left">Left</option>
                    <option value="right">Right</option>
                    <option value="top left">Top Left</option>
                    <option value="top right">Top Right</option>
                    <option value="bottom left">Bottom Left</option>
                    <option value="bottom right">Bottom Right</option>
                  </select>
                </div>
              </div>
              <div class="two-col">
                <div class="input-row">
                  <label for="cfgBgRepeat">Repeat</label>
                  <select id="cfgBgRepeat">
                    <option value="">Default (no-repeat)</option>
                    <option value="no-repeat">No Repeat</option>
                    <option value="repeat">Repeat</option>
                    <option value="repeat-x">Repeat X</option>
                    <option value="repeat-y">Repeat Y</option>
                  </select>
                </div>
                <div class="input-row">
                  <label for="cfgBgBlendMode">Blend Mode</label>
                  <select id="cfgBgBlendMode">
                    <option value="">Default (normal)</option>
                    <option value="normal">Normal</option>
                    <option value="multiply">Multiply</option>
                    <option value="screen">Screen</option>
                    <option value="overlay">Overlay</option>
                    <option value="darken">Darken</option>
                    <option value="lighten">Lighten</option>
                    <option value="color-dodge">Color Dodge</option>
                    <option value="color-burn">Color Burn</option>
                    <option value="hard-light">Hard Light</option>
                    <option value="soft-light">Soft Light</option>
                    <option value="difference">Difference</option>
                    <option value="exclusion">Exclusion</option>
                    <option value="hue">Hue</option>
                    <option value="saturation">Saturation</option>
                    <option value="color">Color</option>
                    <option value="luminosity">Luminosity</option>
                  </select>
                </div>
              </div>
              <div class="input-row">
                <label>Opacity <span id="cfgBgOpacityValue" style="font-weight:400;">100%</span></label>
                <div class="slider-row">
                  <input type="range" id="cfgBgOpacity" min="0" max="100" step="1" value="100">
                </div>
              </div>
            </div>
            <div class="two-col">
              <div class="input-row">
                <label for="cfgLabelMode">Label Mode</label>
                <select id="cfgLabelMode">
                  <option value="smart">Smart (compact abbreviation)</option>
                  <option value="full">Full Name</option>
                  <option value="initials">Initials</option>
                  <option value="entity_id">Entity ID</option>
                  <option value="none">None</option>
                </select>
              </div>
              <div class="input-row">
                <label>Default Entity</label>
                <ha-entity-picker id="cfgDefaultEntity" allow-custom-entity></ha-entity-picker>
              </div>
            </div>
          </div>
        </div>

        <!-- Display Section -->
        <div class="section collapsed" id="section-interaction">
          <div class="section-header" data-section="interaction">
            <h3>Interaction</h3>
            <span class="chevron">&#9660;</span>
          </div>
          <div class="section-body">
            <div class="option-row">
              <div><div class="label">Single-Tap for Switches &amp; Scenes</div><div class="sublabel">Toggle switches and activate scenes with one tap</div></div>
              <ha-switch id="cfgSwitchTap"></ha-switch>
            </div>
            <div class="option-row">
              <div><div class="label">Single-Tap for Lights</div><div class="sublabel">Toggle a light with one tap; select lights by dragging a box around them (Shift/Ctrl-click still adds one)</div></div>
              <ha-switch id="cfgLightTap"></ha-switch>
            </div>
            <div class="option-row">
              <div><div class="label">Show Group Members</div><div class="sublabel">When a group entity on the canvas is selected, also show its members on the canvas as selected</div></div>
              <ha-switch id="cfgGroupMembers"></ha-switch>
            </div>
            <div class="option-row">
              <div><div class="label">Diamond Shape for Groups</div><div class="sublabel">Draw light groups as a diamond so they stand apart from single lights</div></div>
              <ha-switch id="cfgGroupDiamond"></ha-switch>
            </div>
            <div class="option-row">
              <div><div class="label">Undo &amp; Redo Buttons</div><div class="sublabel">Add undo/redo buttons to the control strip so any change can be reverted (off by default)</div></div>
              <ha-switch id="cfgUndo"></ha-switch>
            </div>
            <div class="option-row">
              <div><div class="label">Undo External Changes</div><div class="sublabel">Also record changes made by automations or other users, so they can be undone here</div></div>
              <ha-switch id="cfgUndoExternal"></ha-switch>
            </div>
            <div class="option-row">
              <div><div class="label">Scroll Page Over Canvas</div><div class="sublabel">Vertical touch swipes on the canvas scroll the dashboard; area selection needs a sideways drag. Turn off to reserve all canvas touches for selection.</div></div>
              <ha-switch id="cfgCanvasTouchScroll"></ha-switch>
            </div>
            <div class="input-row">
              <label for="cfgSelectionShape">Drag selection shape</label>
              <select id="cfgSelectionShape"><option value="rectangle">Rectangle (default)</option><option value="hold_lasso">Rectangle — hold for lasso</option><option value="lasso">Freehand lasso</option></select>
              <div class="sublabel">Hold empty space for 300 ms, then draw a freehand selection without lifting. Normal drags remain rectangular.</div>
            </div>
            <div class="option-row">
              <div><div class="label">Tap room to select</div><div class="sublabel">Select lights inside imported or drawn rooms and custom zones</div></div>
              <ha-switch id="cfgRoomTap"></ha-switch>
            </div>
            <div class="input-row"><button type="button" class="add-ce-btn" data-edit-collection="selection_zones">Custom selection zones (${Array.isArray(config.selection_zones)?config.selection_zones.length:0})</button><div class="sublabel">Edit invisible selection polygons; draw visible rooms in the floor plan editor.</div></div>
            <div class="input-row"><button type="button" class="add-ce-btn" data-edit-collection="group_selection_exclusions">Protected lights (${Array.isArray(config.group_selection_exclusions)?config.group_selection_exclusions.length:0})</button><div class="sublabel">Exclude lights from group selection, including lights outside the canvas.</div></div>
            <div class="option-row"><div><div class="label">Detect rooms from walls</div><div class="sublabel">Use enclosed spaces without manually drawing selection polygons</div></div><ha-switch id="cfgAutoRooms"></ha-switch></div>
            <div class="option-row"><div><div class="label">Multi-select button</div><div class="sublabel">Tap individual lights to add or remove them without holding a modifier</div></div><ha-switch id="cfgMultiSelect"></ha-switch></div>
            <div class="option-row"><div><div class="label">Relative brightness</div><div class="sublabel">Preserve relative levels; 100% means the brightest light, not every light</div></div><ha-switch id="cfgRelativeBrightness"></ha-switch></div>
          </div>
        </div>

        <!-- Custom CSS Section -->
        <div class="section" id="section-display">
          <div class="section-header" data-section="display">
            <h3>Display</h3>
            <span class="chevron">&#9660;</span>
          </div>
          <div class="section-body">
            <div class="option-row">
              <div><div class="label">Minimal UI</div><div class="sublabel">Hide circles, show only icons</div></div>
              <ha-switch id="cfgMinimalUI"></ha-switch>
            </div>
            <div class="option-row">
              <div><div class="label">Show Entity Icons</div><div class="sublabel">Display MDI icons on light circles</div></div>
              <ha-switch id="cfgShowIcons"></ha-switch>
            </div>
            <div class="input-row"><label for="cfgIconStyle">Icon style</label><select id="cfgIconStyle"><option value="mdi">Material Design icons</option><option value="emoji">Emoji</option></select></div>
            <div class="option-row">
              <div><div class="label">Icon-Only Mode</div><div class="sublabel">Show icons without filled circles</div></div>
              <ha-switch id="cfgIconOnly"></ha-switch>
            </div>
            <div class="option-row">
              <div><div class="label">Always Show Controls</div><div class="sublabel">Keep brightness/color controls visible</div></div>
              <ha-switch id="cfgAlwaysControls"></ha-switch>
            </div>
            <div class="option-row">
              <div><div class="label">Power Button</div><div class="sublabel">On/off toggle for the selected lights, next to the sliders</div></div>
              <ha-switch id="cfgShowPowerButton"></ha-switch>
            </div>
            <div class="option-row">
              <div class="label">Light Size</div>
              <div class="slider-row" style="flex:0 0 auto;">
                <input type="range" id="cfgLightSize" min="24" max="96" style="width:120px;">
                <span class="slider-value" id="cfgLightSizeValue">56px</span>
              </div>
            </div>
            <div class="option-row">
              <div class="label">Icon Rotation</div>
              <div class="slider-row" style="flex:0 0 auto;">
                <input type="range" id="cfgIconRotation" min="0" max="360" step="1" style="width:120px;">
                <span class="slider-value" id="cfgIconRotationValue">0°</span>
              </div>
            </div>
            <div class="option-row">
              <div><div class="label">Icon Mirror</div><div class="sublabel">Flip all icons horizontally or vertically</div></div>
              <select id="cfgIconMirror" style="padding:6px 10px; border-radius:6px; border:1px solid var(--divider-color, rgba(0,0,0,0.12)); background:var(--card-background-color, #fff); color:var(--primary-text-color, #212121); font-size:14px;">
                <option value="none">None</option>
                <option value="horizontal">Horizontal</option>
                <option value="vertical">Vertical</option>
                <option value="both">Both</option>
              </select>
            </div>
          </div>
        </div>

        <!-- Appearance Section -->
        <div class="section${(config.theme_mode && config.theme_mode !== 'auto') || (config.theme && Object.keys(config.theme).length) ? '' : ' collapsed'}" id="section-appearance">
          <div class="section-header" data-section="appearance">
            <h3>Appearance</h3>
            <span class="chevron">&#9660;</span>
          </div>
          <div class="section-body">
            <div class="input-row">
              <label for="cfgThemeMode">Theme</label>
              <select id="cfgThemeMode">
                <option value="auto">Auto (follow dashboard theme)</option>
                <option value="dark">Dark (original look)</option>
                <option value="light">Light</option>
              </select>
              <div class="sublabel">Auto picks up your Home Assistant theme's colors, card background, and corner radius — including translucent "glass" themes.</div>
            </div>
            <div class="option-row">
              <div><div class="label">Frosted Glass Panels</div><div class="sublabel">Translucent, blurred control panels and header</div></div>
              <ha-switch id="cfgThemeGlass"></ha-switch>
            </div>
            <div class="two-col">
              <div class="input-row">
                <label for="cfgThemeGlassBlur">Glass Blur (px)</label>
                <input type="number" id="cfgThemeGlassBlur" min="0" max="60" step="1" placeholder="16">
              </div>
              <div class="input-row">
                <label for="cfgThemeRadius">Corner radius (px or CSS length)</label>
                <input type="text" id="cfgThemeRadius" placeholder="Theme default">
              </div>
            </div>
            <div class="input-row">
              <label>Accent Color</label>
              <div class="color-input-row">
                <input type="color" id="cfgThemeAccentPicker" value="${this._esc((config.theme && config.theme.accent_color) || '#6366f1')}">
                <input type="text" id="cfgThemeAccent" placeholder="Theme default">
              </div>
              <div class="sublabel">Selection rings, focus outlines, and slider fill</div>
            </div>
            <div class="two-col">
              <div class="input-row">
                <label>Card Background</label>
                <div class="color-input-row">
                  <input type="color" id="cfgThemeCardBgPicker" value="#0a0a0a">
                  <input type="text" id="cfgThemeCardBg" placeholder="Theme default">
                </div>
              </div>
              <div class="input-row">
                <label>Canvas Background</label>
                <div class="color-input-row">
                  <input type="color" id="cfgThemeCanvasBgPicker" value="#0a0a0a">
                  <input type="text" id="cfgThemeCanvasBg" placeholder="Theme default">
                </div>
              </div>
            </div>
            <div class="two-col">
              <div class="input-row">
                <label>Controls Background</label>
                <div class="color-input-row">
                  <input type="color" id="cfgThemeControlsBgPicker" value="#141414">
                  <input type="text" id="cfgThemeControlsBg" placeholder="Theme default">
                </div>
              </div>
              <div class="input-row">
                <label>Slider Track</label>
                <div class="color-input-row">
                  <input type="color" id="cfgThemeSliderTrackPicker" value="#1a1a1a">
                  <input type="text" id="cfgThemeSliderTrack" placeholder="Theme default">
                </div>
              </div>
            </div>
            <div class="two-col">
              <div class="input-row">
                <label>Text Color</label>
                <div class="color-input-row">
                  <input type="color" id="cfgThemeTextPicker" value="#ffffff">
                  <input type="text" id="cfgThemeText" placeholder="Theme default">
                </div>
              </div>
              <div class="input-row">
                <label>Secondary Text</label>
                <div class="color-input-row">
                  <input type="color" id="cfgThemeText2Picker" value="#b3b3b3">
                  <input type="text" id="cfgThemeText2" placeholder="Theme default">
                </div>
              </div>
            </div>
            <div class="two-col">
              <div class="input-row">
                <label>Border Color</label>
                <div class="color-input-row">
                  <input type="color" id="cfgThemeBorderPicker" value="#2a2a2a">
                  <input type="text" id="cfgThemeBorder" placeholder="Theme default">
                </div>
              </div>
              <div class="input-row">
                <label>Grid Dots</label>
                <div class="color-input-row">
                  <input type="color" id="cfgThemeGridPicker" value="#2a2a2a">
                  <input type="text" id="cfgThemeGrid" placeholder="Theme default">
                </div>
              </div>
            </div>
            <div class="two-col">
              <div class="input-row">
                <label>Label Background</label>
                <div class="color-input-row">
                  <input type="color" id="cfgThemeLabelBgPicker" value="#1f1f1f">
                  <input type="text" id="cfgThemeLabelBg" placeholder="Theme default">
                </div>
              </div>
              <div class="input-row">
                <label>Label Text</label>
                <div class="color-input-row">
                  <input type="color" id="cfgThemeLabelTextPicker" value="#ffffff">
                  <input type="text" id="cfgThemeLabelText" placeholder="Theme default">
                </div>
              </div>
            </div>
            <div class="sublabel">All colors accept any CSS color (hex, rgb(), rgba(), color names). Leave a field empty to use the theme's value.</div>
          </div>
        </div>

        <!-- Colors Section -->
        <div class="section collapsed" id="section-colors">
          <div class="section-header" data-section="colors">
            <h3>Colors</h3>
            <span class="chevron">&#9660;</span>
          </div>
          <div class="section-body">
            <div class="input-row">
              <label>Switch On Color</label>
              <div class="color-input-row">
                <input type="color" id="cfgSwitchOnColorPicker" value="${this._esc(config.switch_on_color || '#ffa500')}">
                <input type="text" id="cfgSwitchOnColor" placeholder="#ffa500">
              </div>
            </div>
            <div class="input-row">
              <label>Switch Off Color</label>
              <div class="color-input-row">
                <input type="color" id="cfgSwitchOffColorPicker" value="${this._esc(config.switch_off_color || '#3a3a3a')}">
                <input type="text" id="cfgSwitchOffColor" placeholder="#3a3a3a">
              </div>
            </div>
            <div class="input-row">
              <label>Scene Color</label>
              <div class="color-input-row">
                <input type="color" id="cfgSceneColorPicker" value="${this._esc(config.scene_color || '#6366f1')}">
                <input type="text" id="cfgSceneColor" placeholder="#6366f1">
              </div>
            </div>
            <div class="input-row">
              <label>Binary Sensor On Color</label>
              <div class="color-input-row">
                <input type="color" id="cfgBinarySensorOnColorPicker" value="${this._esc(config.binary_sensor_on_color || '#4caf50')}">
                <input type="text" id="cfgBinarySensorOnColor" placeholder="#4caf50">
              </div>
            </div>
            <div class="input-row">
              <label>Binary Sensor Off Color</label>
              <div class="color-input-row">
                <input type="color" id="cfgBinarySensorOffColorPicker" value="${this._esc(config.binary_sensor_off_color || '#2a2a2a')}">
                <input type="text" id="cfgBinarySensorOffColor" placeholder="#2a2a2a">
              </div>
            </div>
          </div>
        </div>

        <!-- Presets Section -->
        <div class="section collapsed" id="section-presets">
          <div class="section-header" data-section="presets">
            <h3>Presets</h3>
            <span class="chevron">&#9660;</span>
          </div>
          <div class="section-body">
            <div class="input-row">
              <label>Color Presets</label>
              <div class="color-presets-list" id="colorPresetsList">
                ${presets.map((c, i) => `
                  <div class="color-preset-chip" data-index="${i}" style="background:${this._esc(c)};" title="${this._esc(c)}">
                    <span class="remove-preset" data-index="${i}">&times;</span>
                  </div>
                `).join('')}
                <button class="add-preset-btn" id="addPresetBtn" title="Add color preset">+</button>
              </div>
              <input type="color" id="presetColorPicker" style="display:none;">
            </div>
            <div class="option-row">
              <div><div class="label">Show Live Colors</div><div class="sublabel">Display current light colors as presets</div></div>
              <ha-switch id="cfgLiveColors"></ha-switch>
            </div>
            <div class="option-row">
              <div><div class="label">Show matching scenes</div><div class="sublabel">Find scenes for the selected lights, including contained scenes</div></div>
              <ha-switch id="cfgMatchingScenes"></ha-switch>
            </div>
            <div class="option-row">
              <div><div class="label">Show scenes when nothing is selected</div><div class="sublabel">List every scene that involves this card’s lights; selecting lights narrows the list to the scenes for them</div></div>
              <ha-switch id="cfgAlwaysScenes"></ha-switch>
            </div>
            <div class="option-row"><div><div class="label">Save scenes from selection</div><div class="sublabel">Show “Save scene” when lights are selected. Creates a persistent scene containing their current states. Requires Home Assistant scene editing permission.</div></div><ha-switch id="cfgSaveScene"></ha-switch></div>
            <div class="input-row"><button type="button" class="add-ce-btn" id="editScenePreviews">Custom scene previews (${Object.keys(config.scene_previews||{}).length})</button><div class="sublabel">Set color swatches for Hue or other scenes whose palette is not exposed by Home Assistant.</div></div>
            <div class="input-row"><button type="button" class="add-ce-btn" data-edit-collection="scene_members">Custom scene membership (${Object.keys(config.scene_members||{}).length})</button><div class="sublabel">For scenes whose integration does not expose their member lights.</div></div>
            <div class="input-row"><button type="button" class="add-ce-btn" data-edit-collection="group_presets">Lighting combinations (${Array.isArray(config.group_presets)?config.group_presets.length:0})</button><div class="sublabel">Edit card-specific combinations or capture current light states. For persistent HA scenes, use Save scene on the card.</div></div>
            <div class="option-row">
              <div><div class="label">Shuffle &amp; color palettes</div><div class="sublabel">Rearrange existing colors or choose a coordinated palette for selected, lit lights. Power and brightness are retained.</div></div>
              <ha-switch id="cfgShuffleColors"></ha-switch>
            </div>
            <div class="input-row">
              <label>Selection scripts</label><div class="sublabel">Each script receives the selected entities as entity_id. Scripts can have side effects outside the selection.</div>
              <div id="selectionScriptRows">${(Array.isArray(config.script_buttons)?config.script_buttons:[]).map((v,i)=>{const p=typeof v==='string'?{script:v}:v;if(!p)return '';return '<div class="collection-block"><div class="two-col"><input data-script-label="'+i+'" type="text" placeholder="Label" value="'+this._esc(p.name||'')+'"><span>'+this._esc(p.script||'')+' <button type="button" data-remove-script="'+i+'">Remove</button></span></div><details class="advanced-fields"><summary>Script arguments</summary><textarea data-script-data="'+i+'" rows="3" class="custom-css-textarea" placeholder="{}">'+this._esc(p.data?JSON.stringify(p.data,null,2):'')+'</textarea><small>JSON object; entity_id is supplied automatically.</small></details></div>';}).join('')}</div>
              <div class="two-col"><input id="newSelectionScript" list="selectionScriptChoices" placeholder="script.my_script"><button class="add-ce-btn" id="addSelectionScript" type="button">Add script</button></div>
              <datalist id="selectionScriptChoices">${Object.keys(this._hass?.states||{}).filter(id=>id.startsWith('script.')).sort().map(id=>'<option value="'+this._esc(id)+'">').join('')}</datalist>
            </div>
            <div class="input-row">
              <label>Effect Presets</label>
              <datalist id="allEffectsList">
                ${[...new Set(entities.flatMap(id => {
                  const st = this._hass?.states?.[id];
                  return (st && Array.isArray(st.attributes.effect_list)) ? st.attributes.effect_list : [];
                }))].map(e => `<option value="${this._esc(e)}">`).join('')}
              </datalist>
              <div class="effect-presets-list" id="effectPresetsList">
                ${(Array.isArray(config.effect_presets) ? config.effect_presets : []).map((ep, i) => {
                  const epLights = Array.isArray(ep.lights) ? ep.lights : [];
                  const fd = ep.filter_default || '';
                  const fs = ep.filter_selected || '';
                  return `
                  <div class="effect-preset-block" data-index="${i}">
                    <div class="effect-preset-row" data-index="${i}">
                      <input type="text" class="effect-name-input" data-index="${i}" value="${this._esc(ep.effect || '')}" placeholder="Effect name" list="allEffectsList">
                      <span class="effect-icon-label">Icon:</span>
                      <input type="text" class="effect-icon-input" data-index="${i}" value="${this._esc(ep.icon || 'mdi:auto-fix')}" placeholder="mdi:auto-fix" style="max-width:140px;">
                      <button class="remove-effect-preset" data-index="${i}" title="Remove">&times;</button>
                    </div>
                    <div class="effect-lights-row" data-index="${i}">
                      <span class="effect-lights-label">Lights:</span>
                      ${entities.map(id => {
                        const checked = epLights.includes(id);
                        const lname = this._getEntityName(id);
                        return `<label class="effect-light-check"><input type="checkbox" class="effect-light-cb" data-index="${i}" data-entity="${this._esc(id)}"${checked ? ' checked' : ''}><span>${this._esc(lname)}</span></label>`;
                      }).join('')}
                      <span class="effect-lights-hint">${epLights.length === 0 ? '(all)' : ''}</span>
                    </div>
                    <div class="effect-filter-row" data-index="${i}">
                      <span class="effect-filter-label">No selection: show if</span>
                      <select class="effect-filter-select effect-filter-default" data-index="${i}" title="Visibility when no lights are tapped">
                        <option value=""${fd === '' ? ' selected' : ''}>Global default</option>
                        <option value="any"${fd === 'any' ? ' selected' : ''}>any light has it</option>
                        <option value="all"${fd === 'all' ? ' selected' : ''}>all lights have it</option>
                      </select>
                    </div>
                    <div class="effect-filter-row" data-index="${i}">
                      <span class="effect-filter-label">Selection: show if</span>
                      <select class="effect-filter-select effect-filter-selected" data-index="${i}" title="Visibility when lights are selected">
                        <option value=""${fs === '' ? ' selected' : ''}>Global default</option>
                        <option value="any"${fs === 'any' ? ' selected' : ''}>any selected has it</option>
                        <option value="all"${fs === 'all' ? ' selected' : ''}>all selected have it</option>
                      </select>
                    </div>
                  </div>`;
                }).join('')}
                <button class="add-preset-btn" id="addEffectPresetBtn" title="Add effect preset">+</button>
              </div>
            </div>
            <div class="option-row">
              <div><div class="label">Effect visibility (no selection)</div><div class="sublabel">Show effect if any or all lights on the card have it</div></div>
              <select id="cfgEffectFilterDefault" style="padding:6px 10px; border-radius:6px; border:1px solid var(--divider-color, rgba(0,0,0,0.12)); background:var(--card-background-color, #fff); color:var(--primary-text-color, #212121); font-size:14px;">
                <option value="any">If any light has it</option>
                <option value="all">If all lights have it</option>
              </select>
            </div>
            <div class="option-row">
              <div><div class="label">Effect visibility (selected)</div><div class="sublabel">Show effect if any or all selected lights have it</div></div>
              <select id="cfgEffectFilterSelected" style="padding:6px 10px; border-radius:6px; border:1px solid var(--divider-color, rgba(0,0,0,0.12)); background:var(--card-background-color, #fff); color:var(--primary-text-color, #212121); font-size:14px;">
                <option value="any">If any selected has it</option>
                <option value="all">If all selected have it</option>
              </select>
            </div>
            <div class="option-row">
              <div><div class="label">Adaptive Lighting button</div><div class="sublabel">${alSwitches.length
                ? `Effect-style toggle: hands the selected lights to Adaptive Lighting, or pauses it. Detected: ${alSwitches.map(id => this._esc(id)).join(', ')}`
                : 'Effect-style toggle that hands the selected lights to Adaptive Lighting. Requires the adaptive_lighting HACS integration — no switch detected'}</div></div>
              <ha-switch id="cfgAdaptiveEnabled"></ha-switch>
            </div>
            <div class="input-row">
              <label>Adaptive Lighting switch (optional — auto-detected when empty)</label>
              <input type="text" id="cfgAdaptiveSwitch" list="alSwitchesList" placeholder="switch.adaptive_lighting_...">
              <datalist id="alSwitchesList">
                ${alSwitches.map(id => `<option value="${this._esc(id)}">`).join('')}
              </datalist>
            </div>
            <div class="option-row">
              <div><div class="label">Adaptive: turn on lights</div><div class="sublabel">Applying adaptive lighting also turns on lights that are off</div></div>
              <ha-switch id="cfgAdaptiveTurnOn"></ha-switch>
            </div>
            <details class="advanced-fields"><summary>Advanced Adaptive Lighting options</summary>
              <div class="input-row"><label for="cfgAdaptiveName">Button label</label><input id="cfgAdaptiveName" type="text" placeholder="Adaptive"></div>
              <div class="input-row"><label for="cfgAdaptiveIcon">Button icon</label><input id="cfgAdaptiveIcon" type="text" placeholder="mdi:theme-light-dark"></div>
              <div class="input-row"><label for="cfgAdaptiveTransition">Transition (seconds)</label><input id="cfgAdaptiveTransition" type="number" min="0" step="any" placeholder="Integration default"></div>
              ${[['Brightness','cfgAdaptiveBrightness'],['Color','cfgAdaptiveColor'],['Prefer RGB','cfgAdaptiveRGB'],['Clear manual control','cfgAdaptiveClear']].map(([label,id])=>'<div class="option-row"><label for="'+id+'">'+label+'</label><ha-switch id="'+id+'"></ha-switch></div>').join('')}
            </details>
          </div>
        </div>

        <!-- Temperature Section -->
        <div class="section collapsed" id="section-temperature">
          <div class="section-header" data-section="temperature">
            <h3>Temperature Range</h3>
            <span class="chevron">&#9660;</span>
          </div>
          <div class="section-body">
            <div class="two-col">
              <div class="input-row">
                <label for="cfgTempMin">Min Temperature (K)</label>
                <input type="number" id="cfgTempMin" min="1000" max="10000" step="100" placeholder="Auto">
              </div>
              <div class="input-row">
                <label for="cfgTempMax">Max Temperature (K)</label>
                <input type="number" id="cfgTempMax" min="1000" max="10000" step="100" placeholder="Auto">
              </div>
            </div>
          </div>
        </div>

        <!-- Layout Section -->
        <div class="section collapsed" id="section-layout">
          <div class="section-header" data-section="layout">
            <h3>Layout</h3>
            <span class="chevron">&#9660;</span>
          </div>
          <div class="section-body">
            <div class="option-row">
              <div><div class="label">Controls Below Canvas</div><div class="sublabel">Place controls below instead of floating overlay</div></div>
              <ha-switch id="cfgControlsBelow"></ha-switch>
            </div>
            <div class="option-row"><div><div class="label">Draggable floating controls</div><div class="sublabel">Move the floating panel with its handle</div></div><ha-switch id="cfgFloatingDraggable"></ha-switch></div>
            <div class="option-row"><div><div class="label">Automatically place floating controls</div><div class="sublabel">Avoid covering lights, prioritizing selected fixtures</div></div><ha-switch id="cfgFloatingAutoPlace"></ha-switch></div>
            <div class="option-row"><div><div class="label">Compact floating controls</div><div class="sublabel">A smaller panel that covers less of the plan</div></div><ha-switch id="cfgFloatingCompact"></ha-switch></div>
            <div class="option-row"><div><div class="label">Hide floating controls while selecting</div><div class="sublabel">Show the panel only after the pointer gesture finishes</div></div><ha-switch id="cfgFloatingHideSelection"></ha-switch></div>
            <div class="input-row">
              <label for="cfgMobileControlsLayout">Mobile controls layout</label>
              <select id="cfgMobileControlsLayout">
                <option value="compact">Compact — wheel beside presets (default)</option>
                <option value="centered">Centered — wheel above preset banks</option>
              </select>
              <div class="sublabel">Applies to below-plan controls on phones. Undo and redo stay side by side in either layout.</div>
            </div>
          </div>
        </div>

        <!-- Glow Section -->
        <div class="section${glow.enabled ? '' : ' collapsed'}" id="section-glow">
          <div class="section-header" data-section="glow">
            <h3>Glow</h3>
            <span class="chevron">&#9660;</span>
          </div>
          <div class="section-body">
            <div class="option-row">
              <div><div class="label">Enable Glow</div><div class="sublabel">Show shaped glow effects behind entities</div></div>
              <ha-switch id="cfgGlowEnabled"></ha-switch>
            </div>
            <div class="input-row"><label for="cfgGlowRenderer">Glow renderer</label><select id="cfgGlowRenderer"><option value="individual">Individual (default)</option><option value="shared">Shared light diffusion</option></select></div>
            <div class="input-row"><label for="cfgSharedBackend">Shared illumination backend</label><select id="cfgSharedBackend"><option value="cpu">CPU (default)</option><option value="auto">Automatic (worker for larger plans)</option><option value="worker">Web Worker (experimental)</option><option value="webgl">WebGL (experimental)</option></select></div>
            <div class="input-row"><label for="cfgSharedResolution">Shared raster resolution</label><input id="cfgSharedResolution" type="number" min="96" max="640" step="16"></div>
            <div class="option-row"><div><div class="label">Adaptive shared resolution</div><div class="sublabel">Reduce raster resolution while adjusting lights, restore full detail afterwards.</div></div><ha-switch id="cfgSharedAdaptive"></ha-switch></div>
            <div class="option-row"><div><div class="label">Cross-fade light changes</div><div class="sublabel">Dissolve the light field from one state to the next when a scene, preset or door changes it.</div></div><ha-switch id="cfgSharedCrossfade"></ha-switch></div>
            <div class="option-row"><div><div class="label">Dynamic doors</div><div class="sublabel">Update door drawing and light shadows from bound contacts or covers</div></div><ha-switch id="cfgDynamicDoors"></ha-switch></div>
            <div id="glowSettingsGroup" style="display:flex;flex-direction:column;gap:12px;">
              <div class="two-col">
                <div class="input-row">
                  <label for="cfgGlowShape">Shape</label>
                  <select id="cfgGlowShape">
                    <option value="cone">Cone</option>
                    <option value="semicone">Semicone</option>
                    <option value="round">Round</option>
                    <option value="oval">Oval</option>
                    <option value="beam">Beam</option>
                    <option value="spotlight">Spotlight</option>
                    <option value="bar">Bar</option>
                    <option value="custom">Custom (polar)</option>
                  </select>
                </div>
                <div class="input-row">
                  <label for="cfgGlowFalloff">Falloff</label>
                  <select id="cfgGlowFalloff">
                    <option value="smooth">Smooth</option>
                    <option value="linear">Linear</option>
                    <option value="exponential">Exponential</option>
                    <option value="sharp">Sharp</option>
                    <option value="uniform">Uniform</option>
                  </select>
                </div>
              </div>
              <div class="input-row" id="cfgGlowCustomShapeRow" style="display:${(glow.shape || 'cone') === 'custom' ? 'flex' : 'none'};">
                <label for="cfgGlowCustomShape">Custom Shape</label>
                <textarea id="cfgGlowCustomShape" class="custom-css-textarea" rows="4" placeholder="angle, radius (one per line)&#10;0, 1&#10;90, 0.6&#10;180, 1&#10;270, 0.6">${glow.custom_shape ? glow.custom_shape.map(p => p[0] + ', ' + p[1]).join('\n') : ''}</textarea>
                <div class="sublabel" style="margin-top:2px;">Polar coords: angle° (0=down, clockwise), radius 0–1. Min 3 points.</div>
              </div>
              <details class="advanced-fields"><summary>Custom gradient stops</summary><label for="cfgGlowGradient">Position (0–100), opacity (0–1), one pair per line</label><textarea id="cfgGlowGradient" class="custom-css-textarea" rows="3" placeholder="0, 1&#10;50, 0.5&#10;100, 0"></textarea><div class="sublabel">Leave blank to use the selected falloff.</div></details>
              <div class="two-col">
                <div class="input-row">
                  <label for="cfgGlowDirection">Direction (°)</label>
                  <input type="number" id="cfgGlowDirection" min="0" max="360" step="5" placeholder="0">
                </div>
                <div class="input-row">
                  <label for="cfgGlowSpread">Spread</label>
                  <input type="number" id="cfgGlowSpread" min="0.1" max="5" step="0.1" placeholder="1.5">
                </div>
              </div>
              <div class="two-col">
                <div class="input-row">
                  <label for="cfgGlowLength">Length (px or %)</label>
                  <input type="text" id="cfgGlowLength" placeholder="80 or 20%">
                </div>
                <div class="input-row">
                  <label for="cfgGlowWidth">Width (px or %)</label>
                  <input type="text" id="cfgGlowWidth" placeholder="60 or 18%">
                </div>
              </div>
              <div class="two-col">
                <div class="input-row">
                  <label for="cfgGlowBlur">Blur (px)</label>
                  <input type="number" id="cfgGlowBlur" min="0" max="100" step="1" placeholder="12">
                </div>
                <div class="input-row">
                  <label for="cfgGlowColor">Color</label>
                  <div class="color-input-row">
                    <input type="color" id="cfgGlowColorPicker" value="#ffffff">
                    <input type="text" id="cfgGlowColor" placeholder="Auto (entity color)">
                  </div>
                </div>
              </div>
              <div class="option-row">
                <div class="label">Intensity <span id="cfgGlowIntensityValue" style="font-weight:400;">70%</span></div>
                <div class="slider-row" style="flex:0 0 auto;">
                  <input type="range" id="cfgGlowIntensity" min="0" max="100" step="1" style="width:120px;">
                </div>
              </div>
              <div class="option-row">
                <div class="label">Edge Softness <span id="cfgGlowEdgeSoftnessValue" style="font-weight:400;">0%</span></div>
                <div class="slider-row" style="flex:0 0 auto;">
                  <input type="range" id="cfgGlowEdgeSoftness" min="0" max="100" step="1" style="width:120px;">
                </div>
              </div>
              <div class="option-row">
                <div class="label">Start Width <span id="cfgGlowStartWidthValue" style="font-weight:400;">0%</span></div>
                <div class="slider-row" style="flex:0 0 auto;">
                  <input type="range" id="cfgGlowStartWidth" min="0" max="100" step="1" style="width:120px;">
                </div>
              </div>
              <div class="two-col">
                <div class="input-row">
                  <label for="cfgGlowOffsetX">Offset X (px)</label>
                  <input type="number" id="cfgGlowOffsetX" step="1" placeholder="0">
                </div>
                <div class="input-row">
                  <label for="cfgGlowOffsetY">Offset Y (px)</label>
                  <input type="number" id="cfgGlowOffsetY" step="1" placeholder="0">
                </div>
              </div>
              <div class="option-row">
                <div><div class="label">Scale with Brightness</div><div class="sublabel">Adjust glow opacity based on light brightness</div></div>
                <ha-switch id="cfgGlowScaleBrightness"></ha-switch>
              </div>
            </div>
          </div>
        </div>

        <!-- Glow Walls Section -->
        <div class="section${glowWalls.length === 0 ? ' collapsed' : ''}" id="section-glow-walls">
          <div class="section-header" data-section="glow-walls">
            <h3>Glow Walls${glowWalls.length > 0 ? ` (${glowWalls.length})` : ''}</h3>
            <span class="chevron">&#9660;</span>
          </div>
          <div class="section-body">
            <div class="sublabel" style="margin-bottom:8px;">Line segments or boxes that block glow from expanding (like room walls).</div>
            ${glowWalls.length > 0
              ? `<div class="wall-list">${glowWalls.map((w, i) => this._renderWallItem(w, i)).join('')}</div>`
              : ''
            }
            <div class="add-ce-row">
              <button class="add-ce-btn" id="addWallLineBtn" title="Add a line segment wall">+ Line</button>
              <button class="add-ce-btn" id="addWallBoxBtn" title="Add a rectangular wall (box)">+ Box</button>
            </div>
          </div>
        </div>

        <!-- Interaction Section -->
        <div class="section${config.custom_css ? '' : ' collapsed'}" id="section-custom-css">
          <div class="section-header" data-section="custom-css">
            <h3>Custom CSS</h3>
            <span class="chevron">&#9660;</span>
          </div>
          <div class="section-body">
            <div class="input-row">
              <label>Global Custom CSS</label>
              <textarea id="cfgCustomCss" class="custom-css-textarea" rows="6" placeholder="/* Injected into shadow DOM */&#10;.light { ... }&#10;.light-glow { ... }"></textarea>
            </div>
            <div class="sublabel">CSS is injected into the card's shadow DOM. Use per-entity style overrides in each entity's settings.</div>
          </div>
        </div>

      </div>
    `;

    this._setDOMValues();
    this._attachEditorListeners();

    // Restore section collapsed/expanded state from before re-render
    if (this._collapsedSections) {
      Object.entries(this._collapsedSections).forEach(([id, wasCollapsed]) => {
        const el = this.shadowRoot.getElementById(id);
        if (el) el.classList.toggle('collapsed', wasCollapsed);
      });
    }

    this._filterSettings(this._settingsQuery||'');
    // Setup entity pickers after DOM is ready
    requestAnimationFrame(() => {
      this._setupEntityPickers();
      // Double-ensure in case custom element wasn't upgraded yet
      setTimeout(() => this._setupEntityPickers(), 100);
    });
    this._maybeOpenSetupWizard();
  }

  _filterSettings(raw) {
    const root=this.shadowRoot,sections=[...root.querySelectorAll('.card-config > .section')],query=raw.trim().toLowerCase(),was=!!this._settingsQuery;
    if(query&&!was)this._collapsedSections=Object.fromEntries(sections.map(el=>[el.id,el.classList.contains('collapsed')]));
    this._settingsQuery=raw;
    let count=0;
    const words=query.split(/\s+/).filter(Boolean);
    for(const section of sections){
      const corpus=[...section.querySelectorAll('.section-header, .label, label, .sublabel, summary, button, .setup-entry strong')].map(el=>el.textContent).join(' ').toLowerCase();
      const visible=!words.length||words.every(word=>corpus.includes(word));
      section.hidden=!visible;if(visible)count++;
      if(query&&visible)section.classList.remove('collapsed');
      else if(!query&&was&&this._collapsedSections&&Object.hasOwn(this._collapsedSections,section.id))section.classList.toggle('collapsed',this._collapsedSections[section.id]);
    }
    const status=root.getElementById('settingsSearchStatus');
    if(status){status.hidden=!query;status.textContent=query?(count?count+' matching section(s)':'No matching settings. Try another term.') : '';}
  }

  _maybeOpenSetupWizard() {
    if(!this.isConnected||!this._hass||this._config.setup_pending!==true||this._setupOffered||this._setupOpenRaf!=null)return;
    this._setupOpenRaf=requestAnimationFrame(()=>{
      this._setupOpenRaf=null;
      if(!this.isConnected||!this._hass||this._config.setup_pending!==true||this._setupOffered||this.shadowRoot.querySelector('dialog[open]'))return;
      this._setupOffered=true;
      this._openSetupWizard();
    });
  }

  _setDOMValues() {
    const root = this.shadowRoot;
    const c = this._config;

    const setVal = (id, val) => { const el = root.getElementById(id); if (el) el.value = val; };
    setVal('cfgTitle', c.title || '');
    setVal('cfgCanvasHeight', c.canvas_height || 450);
    setVal('cfgAspectRatio', c.aspect_ratio || '');
    setVal('cfgGlowRenderer',c.glow_renderer==='shared'?'shared':'individual');
    setVal('cfgSharedBackend',c.shared_field_backend||'cpu');
    setVal('cfgSharedResolution',c.shared_field_resolution||192);
    setVal('cfgMobileControlsLayout', c.mobile_controls_layout === 'centered' ? 'centered' : 'compact');
    setVal('cfgSelectionShape', ['lasso','hold_lasso'].includes(c.selection_shape) ? c.selection_shape : 'rectangle');
    setVal('cfgGridSize', c.grid_size || 25);
    setVal('cfgLabelMode', c.label_mode === 'friendly_name' ? 'full' : (c.label_mode || 'smart'));

    // Appearance (theme)
    const th = c.theme || {};
    setVal('cfgThemeMode', c.theme_mode || 'auto');
    setVal('cfgThemeGlassBlur', th.glass_blur != null ? th.glass_blur : '');
    setVal('cfgThemeRadius', th.border_radius ?? '');
    const themePairs = {
      cfgThemeAccent: th.accent_color,
      cfgThemeCardBg: th.card_background,
      cfgThemeCanvasBg: th.canvas_background,
      cfgThemeControlsBg: th.controls_background,
      cfgThemeSliderTrack: th.slider_track,
      cfgThemeText: th.text_color,
      cfgThemeText2: th.secondary_text_color,
      cfgThemeBorder: th.border_color,
      cfgThemeGrid: th.grid_color,
      cfgThemeLabelBg: th.label_background,
      cfgThemeLabelText: th.label_text,
    };
    for (const [id, val] of Object.entries(themePairs)) {
      setVal(id, val || '');
      if (val && /^#[0-9a-fA-F]{6}$/.test(val)) setVal(`${id}Picker`, val);
    }
    setVal('cfgLightSize', c.light_size || 56);

    const lsv = root.getElementById('cfgLightSizeValue');
    if (lsv) lsv.textContent = `${c.light_size || 56}px`;

    setVal('cfgIconRotation', c.icon_rotation || 0);
    const irv = root.getElementById('cfgIconRotationValue');
    if (irv) irv.textContent = `${c.icon_rotation || 0}°`;
    setVal('cfgIconMirror', c.icon_mirror || 'none');
    setVal('cfgIconStyle',c.icon_style==='emoji'?'emoji':'mdi');
    setVal('cfgEffectFilterDefault', c.effect_filter_default || 'any');
    setVal('cfgEffectFilterSelected', c.effect_filter_selected || 'all');

    const alObj = (c.adaptive_lighting && typeof c.adaptive_lighting === 'object') ? c.adaptive_lighting : {};
    setVal('cfgAdaptiveSwitch', alObj.switch || '');
    setVal('cfgAdaptiveName',alObj.name||'');
    setVal('cfgAdaptiveIcon',alObj.icon||'');
    setVal('cfgAdaptiveTransition',alObj.transition??'');

    // Background image (ha-picture-upload created programmatically after lazy load)
    let bgUrl = '';
    if (c.background_image) {
      bgUrl = typeof c.background_image === 'string' ? c.background_image : (c.background_image.url || '');
    }
    this._initBgUpload(bgUrl);

    // Background image settings
    const bgObj = (c.background_image && typeof c.background_image === 'object') ? c.background_image : {};
    const setSelectVal = (id, val) => {
      const el = root.getElementById(id);
      if (!el) return;
      const targetVal = val || '';
      let found = false;
      for (const opt of el.options) { if (opt.value === targetVal) { found = true; break; } }
      if (!found && targetVal) {
        const opt = document.createElement('option');
        opt.value = targetVal;
        opt.textContent = targetVal;
        el.appendChild(opt);
      }
      el.value = targetVal;
    };
    setSelectVal('cfgBgSize', bgObj.size || '');
    setSelectVal('cfgBgPosition', bgObj.position || '');
    setSelectVal('cfgBgRepeat', bgObj.repeat || '');
    setSelectVal('cfgBgBlendMode', bgObj.blend_mode || '');
    const bgOpacityPct = bgObj.opacity !== undefined ? Math.round(bgObj.opacity * 100) : 100;
    setVal('cfgBgOpacity', bgOpacityPct);
    const bgOpacityLabel = root.getElementById('cfgBgOpacityValue');
    if (bgOpacityLabel) bgOpacityLabel.textContent = `${bgOpacityPct}%`;

    // Colors
    setVal('cfgSwitchOnColor', c.switch_on_color || '#ffa500');
    setVal('cfgSwitchOnColorPicker', c.switch_on_color || '#ffa500');
    setVal('cfgSwitchOffColor', c.switch_off_color || '#3a3a3a');
    setVal('cfgSwitchOffColorPicker', c.switch_off_color || '#3a3a3a');
    setVal('cfgSceneColor', c.scene_color || '#6366f1');
    setVal('cfgSceneColorPicker', c.scene_color || '#6366f1');
    setVal('cfgBinarySensorOnColor', c.binary_sensor_on_color || '#4caf50');
    setVal('cfgBinarySensorOnColorPicker', c.binary_sensor_on_color || '#4caf50');
    setVal('cfgBinarySensorOffColor', c.binary_sensor_off_color || '#2a2a2a');
    setVal('cfgBinarySensorOffColorPicker', c.binary_sensor_off_color || '#2a2a2a');

    // Temperature
    setVal('cfgTempMin', c.temperature_min ?? (Array.isArray(c.temperature_range)?c.temperature_range[0]:c.temperature_range?.min) ?? '');
    setVal('cfgTempMax', c.temperature_max ?? (Array.isArray(c.temperature_range)?c.temperature_range[1]:c.temperature_range?.max) ?? '');

    // Glow settings
    const g = c.glow || {};
    setVal('cfgGlowShape', g.shape || 'cone');
    // Show/hide custom shape textarea based on shape
    const csRow = root.getElementById('cfgGlowCustomShapeRow');
    if (csRow) csRow.style.display = (g.shape || 'cone') === 'custom' ? 'flex' : 'none';
    const csEl = root.getElementById('cfgGlowCustomShape');
    if (csEl) csEl.value = g.custom_shape ? g.custom_shape.map(p => p[0] + ', ' + p[1]).join('\n') : '';
    setVal('cfgGlowFalloff', g.falloff || 'smooth');
    setVal('cfgGlowGradient',(g.gradient_stops||[]).map(p=>p.join(', ')).join('\n'));
    setVal('cfgGlowDirection', g.direction != null ? g.direction : '');
    setVal('cfgGlowSpread', g.spread != null ? g.spread : '');
    setVal('cfgGlowLength', g.length != null ? g.length : '');
    setVal('cfgGlowWidth', g.width != null ? g.width : '');
    setVal('cfgGlowBlur', g.blur != null ? g.blur : '');
    setVal('cfgGlowOffsetX', g.offset_x != null ? g.offset_x : '');
    setVal('cfgGlowOffsetY', g.offset_y != null ? g.offset_y : '');
    const glowIntensityPct = Math.round((g.intensity != null ? g.intensity : 0.7) * 100);
    setVal('cfgGlowIntensity', glowIntensityPct);
    const glowIntensityLabel = root.getElementById('cfgGlowIntensityValue');
    if (glowIntensityLabel) glowIntensityLabel.textContent = `${glowIntensityPct}%`;
    const glowEdgePct = Math.round((g.edge_softness != null ? g.edge_softness : 0) * 100);
    setVal('cfgGlowEdgeSoftness', glowEdgePct);
    const glowEdgeLabel = root.getElementById('cfgGlowEdgeSoftnessValue');
    if (glowEdgeLabel) glowEdgeLabel.textContent = `${glowEdgePct}%`;
    const glowStartPct = Math.round((g.start_width != null ? g.start_width : 0) * 100);
    setVal('cfgGlowStartWidth', glowStartPct);
    const glowStartLabel = root.getElementById('cfgGlowStartWidthValue');
    if (glowStartLabel) glowStartLabel.textContent = `${glowStartPct}%`;
    setVal('cfgGlowColor', g.color || '');
    if (g.color && /^#[0-9a-fA-F]{6}$/.test(g.color)) {
      setVal('cfgGlowColorPicker', g.color);
    }

    // Custom CSS
    const cssEl = root.getElementById('cfgCustomCss');
    if (cssEl) cssEl.value = c.custom_css || '';

    // Switches
    const switches = {
      cfgEditPositions: this._editPositionsActive,
      cfgMinimalUI: c.minimal_ui || false,
      cfgShowIcons: c.show_entity_icons !== false,
      cfgIconOnly: c.icon_only_mode || false,
      cfgLiveColors: c.show_live_colors || false,
      cfgMatchingScenes: c.show_matching_scenes === true || (c.show_matching_scenes == null && c.show_save_scene === true),
      cfgShuffleColors: c.shuffle_colors !== false,
      cfgAdaptiveEnabled: c.adaptive_lighting === true || !!(c.adaptive_lighting && typeof c.adaptive_lighting === 'object' && c.adaptive_lighting.enabled === true),
      cfgAdaptiveTurnOn: !!(c.adaptive_lighting && typeof c.adaptive_lighting === 'object' && c.adaptive_lighting.turn_on_lights),
      cfgAdaptiveBrightness:alObj.adapt_brightness!==false,
      cfgAdaptiveColor:alObj.adapt_color!==false,
      cfgAdaptiveRGB:alObj.prefer_rgb_color===true,
      cfgAdaptiveClear:alObj.clear_manual_control!==false,
      cfgShowPowerButton: c.show_power_button !== false,
      cfgAlwaysControls: c.always_show_controls || false,
      cfgControlsBelow: c.controls_below !== false,
      cfgFloatingDraggable: c.floating_controls_draggable===true,
      cfgFloatingHideSelection: c.floating_controls_hide_during_selection!==false,
      cfgSwitchTap: c.switch_single_tap || false,
      cfgUndo: c.undo === true,
      cfgUndoExternal: c.undo_external !== false,
      cfgGroupMembers: c.highlight_group_members !== false,
      cfgGroupDiamond: c.group_diamond !== false,
      cfgLightTap: c.light_single_tap || false,
      cfgCanvasTouchScroll: c.canvas_touch_scroll !== false,
      cfgRoomTap: c.tap_room_to_select === true,
      cfgAutoRooms:c.auto_room_detection===true,
      cfgFloatingAutoPlace:c.floating_controls_auto_place===true,
      cfgFloatingCompact:c.floating_controls_compact!==false,
      cfgAlwaysScenes:c.always_show_scenes===true,
      cfgBgAutoAspect: c.background_image?.auto_aspect===true,
      cfgMultiSelect:c.show_multi_select===true,
      cfgRelativeBrightness:c.relative_brightness===true,
      cfgSaveScene:c.show_save_scene!==false,
      cfgThemeGlass: !!(c.theme && c.theme.glass),
      cfgGlowEnabled: !!(g.enabled),
      cfgDynamicDoors: c.dynamic_doors===true,
      cfgSharedAdaptive: c.shared_field_adaptive!==false,
      cfgSharedCrossfade: c.shared_field_crossfade!==false,
      cfgGlowScaleBrightness: g.scale_with_brightness !== false,
    };
    const setChecked = () => {
      Object.entries(switches).forEach(([id, val]) => {
        const el = root.getElementById(id);
        if (el) el.checked = val;
      });
    };
    setChecked();
    requestAnimationFrame(() => setChecked());

    // Per-entity icon-only switches
    requestAnimationFrame(() => {
      root.querySelectorAll('.entity-overrides ha-switch[data-key="iconOnly"]').forEach(sw => {
        const entity = sw.dataset.entity;
        const override = c.icon_only_overrides && c.icon_only_overrides[entity];
        sw.checked = override !== undefined ? override : false;
      });
      // Per-entity glow enabled switches
      root.querySelectorAll('.entity-overrides ha-switch[data-key="glowEnabled"]').forEach(sw => {
        const entity = sw.dataset.entity;
        const override = c.glow_overrides && c.glow_overrides[entity];
        sw.checked = override ? override.enabled === true : false;
      });
    });
  }




  _openSetupWizard() {
    const C=SpatialLightColorCard,root=this.shadowRoot,esc=v=>this._esc(v??'');
    if(root.querySelector('dialog[open]'))return;
    this._setupOffered=true;
    const first=this._config.setup_pending===true||(!(this._config.entities||[]).length&&!this._config.floorplan_geometry&&!this._config.easy_floorplan_source);
    const modes=[
      ['areas','Arrange by Home Assistant areas','Recommended · use your existing rooms, no drawing needed.'],
      ['link','Link an Easy Floorplan','Keep geometry and device positions synchronized.'],
      ['image','Upload a floor plan','Choose an image, then tap to place your lights.'],
      ['draw','Draw a floor plan','Draw walls or rooms, then place your lights.'],
      ['blank','Freeform canvas','Start with lights automatically arranged on a simple canvas.']
    ];
    const dialog=document.createElement('dialog');dialog.className='setup-dialog';dialog.setAttribute('aria-label','Set up Spatial Lights');
    dialog.innerHTML='<div class="setup-top"><strong>Set up Spatial Lights</strong><button type="button" data-setup-close aria-label="Close setup">×</button></div>'+
      '<div class="setup-steps" aria-label="Setup progress">'+['Layout','Lights / plan','Review'].map((v,i)=>'<span data-setup-step="'+(i+1)+'">'+(i+1)+'. '+v+'</span>').join('')+'</div>'+
      '<section data-setup-page="1"><h3>How is your home arranged?</h3><p class="setup-description">Pick the easiest way to start. You can refine the layout later.</p><div class="setup-options">'+modes.map(([id,title,desc])=>'<button type="button" data-setup-mode="'+id+'"><strong>'+esc(title)+'</strong><small>'+esc(desc)+'</small></button>').join('')+'</div></section>'+
      '<section data-setup-page="2" hidden><h3 id="setupFieldsHeading"></h3><p class="setup-description" id="setupFieldsDescription"></p><div class="setup-fields"></div></section>'+
      '<section data-setup-page="3" hidden><h3>Ready to set up?</h3><p class="setup-description" id="setupReview"></p><div class="setup-preview" id="setupPreview" hidden></div>'+
      (first?'<div class="setup-review-options"><label><input id="setupGlows" type="checkbox" checked><span>Show light glows<small>See colors spread across the plan; you can adjust the appearance later.</small></span></label><label><input id="setupUndo" type="checkbox" checked><span>Undo and redo light changes</span></label><label><input id="setupMultiSelect" type="checkbox"><span>Show optional multi-select button<small>Tap to add or remove lights individually.</small></span></label><label><input id="setupScenes" type="checkbox" checked><span>Show matching scenes and allow saving scenes</span></label></div>':'<p class="setup-description">Your existing control and appearance preferences will be retained.</p>')+'</section>'+
      '<p class="setup-message" role="status"></p><div class="setup-bottom"><button type="button" id="setupBack" hidden>Back</button><button data-setup-close type="button">Cancel</button><button type="button" id="setupApply" class="setup-primary">Continue</button></div>';
    root.appendChild(dialog);
    const q=k=>dialog.querySelector(k),fields=q('.setup-fields'),message=q('.setup-message'),apply=q('#setupApply');
    let step=1,mode='areas',imageData=null,imageUrl='',source=null,linkedPreview=null,loading=false,modeVersion=0,fileVersion=0,linkRequest=0,renderedMode=null;
    const states=this._hass?.states||{},registry=this._hass?.entities||{},devices=this._hass?.devices||{},areaMap=this._hass?.areas||{};
    const available=Object.keys(states).filter(id=>id.startsWith('light.')&&!Array.isArray(states[id]?.attributes?.entity_id)&&!states[id]?.attributes?.is_hue_group&&registry[id]?.platform!=='group').sort();
    const chosen=new Set(first?available:available.filter(id=>(this._config.entities||[]).includes(id)));
    if(!chosen.size&&first)available.forEach(id=>chosen.add(id));
    const setMessage=m=>message.textContent=m;
    const groupKey=id=>registry[id]?.area_id||devices[registry[id]?.device_id]?.area_id||'__unassigned__';
    const groups=new Map();for(const id of available){const area=groupKey(id);if(!groups.has(area))groups.set(area,[]);groups.get(area).push(id);}
    const groupName=area=>areaMap[area]?.name||(area==='__unassigned__'?'Unassigned':area);
    const groupEntries=[...groups].sort((a,b)=>groupName(a[0]).localeCompare(groupName(b[0])));
    const lightsHtml=()=>'<label>Search lights<input id="setupLightSearch" type="search" placeholder="Name or entity ID"></label><label><input id="setupAll" type="checkbox"> Select all <span id="setupCount"></span></label><div class="setup-light-list">'+groupEntries.map(([area,ids],i)=>'<details open data-setup-area="'+i+'"><summary><label><input type="checkbox" data-setup-area-check="'+i+'"> '+esc(groupName(area))+' · '+ids.length+'</label></summary>'+ids.map(id=>'<label data-setup-light-row><input type="checkbox" name="setupLight" value="'+esc(id)+'">'+esc(states[id]?.attributes?.friendly_name||id)+(states[id]?.state==='unavailable'?' (unavailable)':'')+'</label>').join('')+'</details>').join('')+'</div>';
    const syncLights=()=>{
      fields.querySelectorAll('[name=setupLight]').forEach(c=>c.checked=chosen.has(c.value));
      const all=q('#setupAll');if(all){all.checked=available.length>0&&chosen.size===available.length;all.indeterminate=chosen.size>0&&chosen.size<available.length;}
      fields.querySelectorAll('[data-setup-area-check]').forEach(c=>{const ids=groupEntries[Number(c.dataset.setupAreaCheck)][1],n=ids.filter(id=>chosen.has(id)).length;c.checked=n===ids.length;c.indeterminate=n>0&&n<ids.length;});
      if(q('#setupCount'))q('#setupCount').textContent='('+chosen.size+' of '+available.length+')';
      updateContinue();
    };
    const bindLights=()=>{
      q('#setupAll')?.addEventListener('change',e=>{available.forEach(id=>e.target.checked?chosen.add(id):chosen.delete(id));syncLights();});
      fields.querySelectorAll('[data-setup-area-check]').forEach(c=>c.onchange=()=>{groupEntries[Number(c.dataset.setupAreaCheck)][1].forEach(id=>c.checked?chosen.add(id):chosen.delete(id));syncLights();});
      fields.querySelectorAll('[name=setupLight]').forEach(c=>c.onchange=()=>{c.checked?chosen.add(c.value):chosen.delete(c.value);syncLights();});
      q('#setupLightSearch')?.addEventListener('input',e=>{
        const needle=e.target.value.trim().toLowerCase();
        fields.querySelectorAll('[data-setup-light-row]').forEach(row=>{const c=row.querySelector('input');row.hidden=!row.textContent.toLowerCase().includes(needle)&&!c.value.includes(needle);});
        fields.querySelectorAll('[data-setup-area]').forEach(el=>{el.hidden=![...el.querySelectorAll('[data-setup-light-row]')].some(row=>!row.hidden);});
      });
      syncLights();
    };
    const readImage=uri=>new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve({w:img.naturalWidth,h:img.naturalHeight});img.onerror=()=>reject(Error('Could not load this image'));img.src=uri;});
    function updateContinue(){
      apply.disabled=loading||(step===2&&(mode==='link'?!source:!chosen.size||(mode==='image'&&!imageData&&!imageUrl.trim())));
    }
    const showStep=n=>{
      step=n;setMessage('');dialog.querySelectorAll('[data-setup-page]').forEach(el=>el.hidden=Number(el.dataset.setupPage)!==step);
      dialog.querySelectorAll('[data-setup-step]').forEach(el=>{if(Number(el.dataset.setupStep)===step)el.setAttribute('aria-current','step');else el.removeAttribute('aria-current');});
      q('#setupBack').hidden=step===1;
      apply.textContent=step===3?(mode==='draw'?'Draw your plan':mode==='image'?'Place lights':'Finish setup'):'Continue';
      if(step===2&&renderedMode!==mode)renderFields();
      if(step===3)renderReview();
      updateContinue();
    };
    const renderFields=()=>{
      renderedMode=mode;
      const version=++modeVersion;
      if(mode==='link'){
        q('#setupFieldsHeading').textContent='Find your existing floor plan';
        q('#setupFieldsDescription').textContent='Select an Easy Floorplan card and floor from a saved dashboard.';
        fields.innerHTML='<label>Dashboard URL path<input id="setupDashboard" value="'+esc(window.location.pathname.split('/').filter(Boolean)[0]||'lovelace')+'"></label><button type="button" id="setupFind">Find floor plans</button><label>Source<select id="setupSource" disabled></select></label><label>Floor<select id="setupFloor" disabled></select></label>';
        source=null;linkedPreview=null;
        q('#setupFind').onclick=async()=>{
          const request=++linkRequest,valid=()=>dialog.isConnected&&modeVersion===version&&linkRequest===request;
          const dashboard=q('#setupDashboard').value.trim().replace(/^\/+|\/+$/g,''),normalized=dashboard==='lovelace'?null:dashboard;
          const select=q('#setupSource'),floor=q('#setupFloor');select.replaceChildren();floor.replaceChildren();select.disabled=true;floor.disabled=true;source=null;linkedPreview=null;updateContinue();setMessage('Finding floor plans…');
          try{
            const raw=await this._hass.callWS({type:'lovelace/config',url_path:normalized||null});if(!valid())return;
            const options=(raw.views||[]).flatMap((v,i)=>C.findEasyFloorplanCards(v).map((c,j)=>({...c,view:v.path||String(i),card_index:j,label:(v.title||v.path||i)+' / '+c.label})));
            if(!options.length){setMessage('No Easy Floorplan cards found. Try another dashboard or go back to choose a different layout.');return;}
            options.forEach((c,i)=>{const o=document.createElement('option');o.value=i;o.textContent=c.label;select.appendChild(o);});select.disabled=false;
            const update=()=>{
              const c=options[Number(select.value)];floor.replaceChildren();const fs=C.easyFloorplanFloors(c.config);
              fs.forEach((f,i)=>{const o=document.createElement('option');o.value=i;o.textContent=f.name||f.id||'Floor '+(i+1);floor.appendChild(o);});floor.disabled=false;
              const sync=()=>{const selected=fs[Number(floor.value)];source=null;linkedPreview=null;if(selected){try{linkedPreview=C.importEasyFloorplan(c.config,selected.id,this._config).config;source={...(normalized?{dashboard:normalized}:{}),view:c.view,card_index:c.card_index,...(selected.id!=null?{floor:selected.id}:{})};}catch(err){setMessage(String(err.message||err));}}updateContinue();};
              floor.onchange=sync;sync();
            };select.onchange=update;update();setMessage(options.length+' floor plan(s) found.');
          }catch(err){if(valid())setMessage('Could not read dashboard: '+String(err.message||err));}
        };q('#setupFind').click();
      }else{
        q('#setupFieldsHeading').textContent=mode==='image'?'Choose an image and lights':'Which lights do you want to control?';
        q('#setupFieldsDescription').textContent='Select whole areas or individual lights. You can add or remove lights later.';
        fields.innerHTML=(mode==='image'?'<label>Image URL<input id="setupImageUrl" placeholder="/local/floorplan.png" value="'+esc(imageUrl)+'"></label><label>Or choose a PNG, JPG or WebP file<input id="setupImageFile" type="file" accept="image/png,image/jpeg,image/webp"></label><p class="sublabel">Files up to 2 MB are embedded in the card configuration; a /local URL is preferable for large plans.</p>':'')+lightsHtml();
        bindLights();
        if(mode==='image'){
          q('#setupImageUrl').oninput=e=>{imageUrl=e.target.value;imageData=null;fileVersion++;loading=false;updateContinue();};
          q('#setupImageFile').onchange=e=>{
            const file=e.target.files?.[0],request=++fileVersion;imageData=null;
            if(!file){loading=false;updateContinue();return;}
            if(file.size>2000000){setMessage('Choose a smaller image or use a URL.');loading=false;updateContinue();return;}
            loading=true;updateContinue();
            const reader=new FileReader(),valid=()=>dialog.isConnected&&modeVersion===version&&fileVersion===request;
            reader.onload=()=>{if(valid()){imageData=reader.result;imageUrl='';q('#setupImageUrl').value='';loading=false;setMessage('Image selected.');updateContinue();}};
            reader.onerror=()=>{if(valid()){loading=false;setMessage('Could not read the image file.');updateContinue();}};
            reader.readAsDataURL(file);
          };
        }
      }
    };
    const renderReview=()=>{
      const plan=mode==='areas'?C.areaSetupLayout(this._hass,[...chosen]):mode==='link'?linkedPreview:null;
      const count=mode==='link'?plan?.entities?.length||0:chosen.size;
      q('#setupReview').textContent=modes.find(v=>v[0]===mode)[1]+' · '+count+' '+(count===1?'light / entity':'lights / entities')+'. '+(mode==='draw'?'Next: draw the plan, then place your lights.':mode==='image'?'Next: tap the physical location of each light.':mode==='areas'?'Your lights will already be arranged in rooms.':'You can edit the result later.');
      const preview=q('#setupPreview');preview.hidden=!plan?.floorplan_geometry;
      if(!preview.hidden){
        const p=C.normalizeImportedPlan(plan.floorplan_geometry),f=C.importedPlanFrame(p);
        const html=C.prototype._renderImportedPlan.call({_escapeHtml:esc},p);
        const dots=Object.values(plan.positions||{}).map(v=>'<circle cx="'+Number(v.x)*f.W/100+'" cy="'+Number(v.y)*f.H/100+'" r="9" fill="#f5c977" stroke="#715624" stroke-width="1.5"/>').join('');
        preview.innerHTML=html.replace('</svg>',dots+'</svg>');
      }
    };
    const choose=id=>{
      if(mode!==id){mode=id;renderedMode=null;modeVersion++;loading=false;}
      dialog.querySelectorAll('[data-setup-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.setupMode===mode)));
      updateContinue();
    };
    dialog.querySelectorAll('[data-setup-mode]').forEach(b=>b.onclick=()=>choose(b.dataset.setupMode));
    dialog.querySelectorAll('[data-setup-close]').forEach(b=>b.onclick=()=>dialog.close());
    q('#setupBack').onclick=()=>{if(!loading&&step>1)showStep(step-1);};
    apply.onclick=async()=>{
      if(loading||apply.disabled)return;
      if(step<3){showStep(step+1);return;}
      const ids=available.filter(id=>chosen.has(id));
      let next={...this._config};
      if(first){
        const glow=q('#setupGlows').checked,scenes=q('#setupScenes').checked;
        next={...next,undo:q('#setupUndo').checked,show_matching_scenes:scenes,show_save_scene:scenes,show_live_colors:true,selection_shape:'hold_lasso',show_multi_select:!!q('#setupMultiSelect').checked,tap_room_to_select:true,auto_room_detection:true,floating_controls_auto_place:true,
          ...(glow?{glow_renderer:'shared',glow:{enabled:true,shape:'round',width:'18%',length:'18%',intensity:.7,scale_with_brightness:true}}:{glow:{...next.glow,enabled:false}})};
      }
      next.glow_walls=[];next.canvas_elements=[];delete next.selection_zones;
      delete next.setup_pending;delete next.easy_floorplan_source;delete next.easy_floorplan;delete next.easy_floorplan_floor;delete next.floorplan_geometry;delete next.background_image;delete next.aspect_ratio;
      if(!first&&((this._config.entities||[]).length||this._config.floorplan_geometry||this._config.easy_floorplan_source)&&!window.confirm('Replace this card’s existing layout?'))return;
      if(mode==='link'){if(!source)return;next={...next,entities:[],positions:{},easy_floorplan_source:source};}
      else if(mode==='areas'){const layout=C.areaSetupLayout(this._hass,ids);next={...next,...layout,tap_room_to_select:first?true:(this._config.tap_room_to_select??true)};}
      else{
        next.entities=ids;next.positions={};
        if(mode==='image'){
          const uri=imageUrl.trim()||imageData;if(!uri){setMessage('Choose an image or enter its URL.');return;}
          loading=true;updateContinue();
          try{const ratio=await readImage(uri);if(!dialog.isConnected)return;next.background_image={url:uri,auto_aspect:true,size:'contain'};next.aspect_ratio=ratio.w+':'+ratio.h;}
          catch(err){setMessage(String(err.message||err));return;}finally{loading=false;updateContinue();}
        }
      }
      if(!next.entities.includes(next.default_entity))delete next.default_entity;
      dialog.close();
      if(mode==='image'||mode==='draw'){this._openGeometryEditor(mode==='image'?'place':'wall',next,{mode});return;}
      this._config=next;this._fireConfigChanged();this._render();
    };
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});choose(mode);showStep(1);dialog.showModal();
  }

  _openGeometryEditor(initialMode='move',baseConfig=this._config,guided=null) {
    if(baseConfig.easy_floorplan_source||this.shadowRoot.querySelector('.geometry-editor-dialog[open]'))return;
    const root=this.shadowRoot,C=SpatialLightColorCard,esc=v=>this._esc(v??'');
    let draft=C.geometryEditorDraft(baseConfig),undo=[],redo=[],selected=null,mode=initialMode,drag=null,vertices=[];
    let placementId='',identifying=false;
    const clone=v=>JSON.parse(JSON.stringify(v));
    const dialog=document.createElement('dialog');
    dialog.className='geometry-editor-dialog';
    dialog.setAttribute('aria-label','Floor geometry editor');
    dialog.innerHTML='<div class="geometry-editor-top"><strong>Floor geometry</strong><div><button type="button" data-ge-action="undo">Undo</button><button type="button" data-ge-action="redo">Redo</button><button type="button" data-ge-action="cancel">Cancel</button><button type="button" data-ge-action="apply" class="ge-primary">'+(guided?'Finish setup':'Apply')+'</button></div></div>'+
      (guided?'<div class="geometry-setup-progress"><div><strong id="geSetupStep"></strong><small id="geSetupHelp"></small></div><button type="button" id="geSetupNext" class="ge-primary">Next: place lights</button></div>':'')+
      '<div class="geometry-toolbar" role="toolbar" aria-label="Drawing tools">'+
      [['move','Select / move'],['pan','Pan'],['wall','Wall'],['door','Door'],['room','Room'],['polygon','Polygon room'],['furniture','Furniture'],['label','Add label'],['light','Add light'],['place','Place lights']].map(([id,label])=>'<button type="button" data-ge-mode="'+id+'">'+label+'</button>').join('')+
      '<label><input type="checkbox" id="geSnap" checked> Snap</label><button type="button" data-ge-action="finish" hidden>Finish room</button><button type="button" data-ge-action="delete">Delete</button><button type="button" data-ge-action="check">Check plan</button><div class="geometry-zoom"><button type="button" data-ge-action="zoom-out" aria-label="Zoom out">−</button><button type="button" data-ge-action="fit">Fit</button><button type="button" data-ge-action="zoom-in" aria-label="Zoom in">+</button></div></div>'+
      '<div class="geometry-placement" hidden><label for="gePlacementSelect" id="gePlacementProgress"></label><select id="gePlacementSelect" aria-label="Light to place"></select><button type="button" id="geIdentify" title="Request a native short flash; device behavior varies">Flash</button><button type="button" id="gePlacementSkip">Next</button><small id="gePlacementHint" role="status"></small></div>'+
      '<div class="geometry-editor-body"><div class="geometry-workspace"><div class="geometry-plan"><div class="geometry-drawing"></div><svg class="geometry-hit" aria-label="Editable plan"><g></g></svg></div><p class="geometry-message" role="status"></p></div>'+
      '<aside class="geometry-inspector"><div id="geToolSettings"></div><div id="geInspector"></div><details class="advanced-fields"><summary>Plan appearance & bounds</summary><div id="gePlanSettings"></div></details><div id="geCheck"></div></aside></div>';
    root.appendChild(dialog);
    const q=sel=>dialog.querySelector(sel),stage=q('.geometry-plan'),svg=q('.geometry-hit'),hit=svg.querySelector('g'),msg=q('.geometry-message'),workspace=q('.geometry-workspace');
    let zoom=1,pan=null,checkOpen=false;
    const setZoom=(value,cx,cy)=>{
      const rect=stage.getBoundingClientRect(),wr=workspace.getBoundingClientRect();
      const x=cx??wr.left+wr.width/2,y=cy??wr.top+wr.height/2;
      const fx=(x-rect.left)/Math.max(1,rect.width),fy=(y-rect.top)/Math.max(1,rect.height);
      zoom=Math.max(1,Math.min(8,value));
      stage.style.width=(zoom*100)+'%';stage.style.maxWidth='none';
      const after=stage.getBoundingClientRect();
      workspace.scrollLeft+=(after.left+fx*after.width)-x;workspace.scrollTop+=(after.top+fy*after.height)-y;
      if(zoom===1){workspace.scrollLeft=0;workspace.scrollTop=0;}
      q('[data-ge-action="fit"]').textContent=zoom===1?'Fit':Math.round(zoom*100)+'%';
    };
    workspace.addEventListener('wheel',e=>{
      if(e.ctrlKey||e.metaKey){e.preventDefault();if(!drag&&!pan)setZoom(zoom*Math.exp(-e.deltaY*.002),e.clientX,e.clientY);}
    },{passive:false});
    const setMessage=t=>{msg.textContent=t;};
    const getList=k=>k==='light'?draft.lights:draft.plan[k];
    const object=()=>selected?getList(selected.kind)?.[selected.index]:null;
    const save=before=>{
      if(JSON.stringify(before)===JSON.stringify(draft))return;
      undo.push(before);if(undo.length>80)undo.shift();redo=[];
    };
    const actionButton=id=>q('[data-ge-action="'+id+'"]');
    const toolModes={move:'Drag a light, wall, door, room or piece of furniture; select walls or rooms to move their handles.',pan:'Drag to pan; use + / − or Ctrl-wheel to zoom.',
      wall:'Drag from one wall endpoint to the other.',
      door:'Tap near a wall to place a door. Bind a contact or cover in the inspector.',
      room:'Drag a rectangle to create a room selection area.',
      polygon:'Tap the room vertices, then Finish room.',
      furniture:'Choose a symbol and tap the plan to place it.',
      label:'Tap the plan to add a text label. Edit its text and appearance in the inspector.',
      light:'Choose or enter an entity, then tap the plan to place it.',
      place:'Choose a light above, optionally flash it, then tap its physical location.'};
    const frame=()=>C.importedPlanFrame(draft.plan);
    const snap=(p,ends=false)=>{
      if(!q('#geSnap').checked)return p;
      if(ends){
        let best=null,d=18;
        for(const [index,w] of draft.plan.walls.entries())for(const end of [1,2]){
          if(drag&&!drag.draw&&selected?.kind==='walls'&&selected.index===index&&(drag.handle===undefined||Number(drag.handle)===end))continue;
          const x=w['x'+end],y=w['y'+end];
          const z=Math.hypot(p.x-x,p.y-y);if(z<d){d=z;best={x,y};}
        }
        if(best)return best;
      }
      return {x:Math.round(p.x/10)*10,y:Math.round(p.y/10)*10};
    };
    const point=e=>{
      const matrix=hit.getScreenCTM();
      if(!matrix)return {x:0,y:0};
      const p=svg.createSVGPoint();p.x=e.clientX;p.y=e.clientY;
      const v=p.matrixTransform(matrix.inverse());
      return {x:Math.max(0,Math.min(draft.plan.width,v.x)),y:Math.max(0,Math.min(draft.plan.height,v.y))};
    };
    const doorAt=(p,length=80)=>{
      const w=C.nearestGeometryWall(draft.plan,p.x,p.y,Math.max(30,Math.min(draft.plan.width,draft.plan.height)*.05));
      if(!w)return null;
      const l=Math.max(4,Math.min(length,w.len)),t=Math.max(l/2/w.len,Math.min(1-l/2/w.len,w.t));
      return {x:w.wall.x1+(w.wall.x2-w.wall.x1)*t,y:w.wall.y1+(w.wall.y2-w.wall.y1)*t,length:l,angle:w.angle};
    };
    const placementLights=()=>draft.lights.filter(l=>l.id.startsWith('light.'));
    // Lights on the drawing carry the name people know them by, not the entity id.
    const lightLabel=id=>{const name=String(this._hass?.states?.[id]?.attributes?.friendly_name||id.split('.')[1]);return name.length>24?name.slice(0,23)+'…':name;};
    const renderPlacement=()=>{
      const panel=q('.geometry-placement');panel.hidden=mode!=='place';if(panel.hidden)return;
      const all=placementLights(),pending=C.geometryPlacementQueue(draft);
      if(!all.some(l=>l.id===placementId))placementId=pending[0]||'';
      const select=q('#gePlacementSelect');
      const options='<option value="">Choose a light…</option>'+all.map(l=>'<option value="'+esc(l.id)+'">'+esc((l.placementPending?'○ ':'✓ ')+(this._hass?.states?.[l.id]?.attributes?.friendly_name||l.id)+' ('+l.id+')')+'</option>').join('');
      if(select.dataset.options!==options){select.innerHTML=options;select.dataset.options=options;}
      select.value=placementId;
      q('#gePlacementProgress').textContent=(all.length-pending.length)+' / '+all.length+' placed';
      q('#geIdentify').disabled=identifying||!C.geometryIdentifyService(this._hass,placementId)||typeof this._hass?.callService!=='function';
      q('#gePlacementSkip').disabled=!pending.length;
      q('#gePlacementHint').textContent=placementId?'Tap the plan to place this light. '+(q('#geIdentify').disabled?'Native flash unavailable or in progress.':'Flash is optional; behavior varies by device.'):(pending.length?'Choose a light to continue.':'All lights placed. Choose one to reposition it, or Apply.');
    };
    q('#gePlacementSelect').onchange=e=>{placementId=e.target.value;renderPlacement();};
    q('#gePlacementSkip').onclick=()=>{
      const ids=C.geometryPlacementQueue(draft);placementId=ids[(ids.indexOf(placementId)+1)%ids.length]||'';renderPlacement();
    };
    q('#geIdentify').onclick=async()=>{
      if(identifying||!placementId)return;
      const id=placementId;identifying=true;renderPlacement();
      try{const ok=await C.identifyGeometryLight(this._hass,id);if(dialog.isConnected)setMessage(ok?'Flash requested for '+id+'.':'Native flash is unavailable for '+id+'.');}
      catch(err){if(dialog.isConnected)setMessage('Flash failed: '+String(err?.message||err));}
      finally{identifying=false;if(dialog.isConnected)renderPlacement();}
    };
    const draw=()=>{
      const f=frame();stage.style.aspectRatio=f.W+' / '+f.H;
      svg.setAttribute('viewBox','0 0 '+f.W+' '+f.H);svg.setAttribute('preserveAspectRatio','none');hit.setAttribute('transform',f.transform);
      q('.geometry-drawing').innerHTML=C.prototype._renderImportedPlan.call({_escapeHtml:esc},draft.plan);
      const p=draft.plan,active=(k,i)=>selected?.kind===k&&selected?.index===i;
      const data=(k,i,extra='')=>' data-ge-kind="'+k+'" data-ge-index="'+i+'" '+extra;
      let html='';
      p.areas.forEach((a,i)=>{html+='<polygon points="'+a.points.map(v=>v.x+','+v.y).join(' ')+'" fill="'+(active('areas',i)?'rgba(0,160,255,.15)':'transparent')+'" stroke="'+(active('areas',i)?'#03a9f4':'transparent')+'" stroke-width="3"'+data('areas',i)+'/>';});
      p.walls.forEach((w,i)=>{html+='<line x1="'+w.x1+'" y1="'+w.y1+'" x2="'+w.x2+'" y2="'+w.y2+'" stroke="'+(active('walls',i)?'#03a9f4':'transparent')+'" stroke-width="18" stroke-linecap="round"'+data('walls',i)+'/>';});
      p.furniture.forEach((v,i)=>{html+='<rect x="'+(-v.w/2)+'" y="'+(-v.h/2)+'" width="'+v.w+'" height="'+v.h+'" transform="translate('+v.x+' '+v.y+') rotate('+v.angle+')" fill="'+(active('furniture',i)?'rgba(0,160,255,.15)':'transparent')+'" stroke="'+(active('furniture',i)?'#03a9f4':'transparent')+'" stroke-width="3"'+data('furniture',i)+'/>';});
      p.openings.forEach((v,i)=>{html+='<line x1="'+(-v.length/2)+'" y1="0" x2="'+v.length/2+'" y2="0" transform="translate('+v.x+' '+v.y+') rotate('+v.angle+')" stroke="'+(active('openings',i)?'#03a9f4':'rgba(0,160,255,.13)')+'" stroke-width="20" stroke-linecap="round"'+data('openings',i)+'/>';});
      p.texts.forEach((v,i)=>{html+='<circle cx="'+v.x+'" cy="'+v.y+'" r="14" fill="'+(active('texts',i)?'#03a9f4':'transparent')+'"'+data('texts',i)+'/>';});
      draft.lights.forEach((v,i)=>{
        if(mode==='place'&&v.placementPending)return;
        html+='<g'+data('light',i)+(v.placementPending?' opacity=".45"':'')+'><circle cx="'+v.x+'" cy="'+v.y+'" r="15" fill="'+(active('light',i)?'#03a9f4':'#f7dca7')+'" stroke="#5b5361" stroke-width="2"/><text x="'+v.x+'" y="'+(v.y+29)+'" font-size="13" fill="currentColor" stroke="var(--card-background-color,#fff)" stroke-width="3" paint-order="stroke" text-anchor="middle" pointer-events="none">'+esc(lightLabel(v.id))+'</text></g>';
      });
      const obj=object();
      if(obj&&selected.kind==='walls'){
        for(const end of [1,2])html+='<circle cx="'+obj['x'+end]+'" cy="'+obj['y'+end]+'" r="9" fill="#03a9f4" stroke="white" stroke-width="2"'+data('walls',selected.index,'data-ge-handle="'+end+'"')+'/>';
      }
      if(obj&&selected.kind==='areas')obj.points.forEach((v,i)=>{html+='<circle cx="'+v.x+'" cy="'+v.y+'" r="8" fill="#03a9f4" stroke="white" stroke-width="2"'+data('areas',selected.index,'data-ge-handle="'+i+'"')+'/>';});
      if(vertices.length)html+='<polyline points="'+vertices.map(p=>p.x+','+p.y).join(' ')+'" fill="none" stroke="#03a9f4" stroke-width="3"/>'+vertices.map(v=>'<circle cx="'+v.x+'" cy="'+v.y+'" r="6" fill="#03a9f4"/>').join('');
      if(drag&&drag.draw){
        const a=drag.start,b=drag.end||a;
        html+=drag.draw==='wall'?'<line x1="'+a.x+'" y1="'+a.y+'" x2="'+b.x+'" y2="'+b.y+'" stroke="#03a9f4" stroke-width="6" stroke-dasharray="8 4"/>':'<rect x="'+Math.min(a.x,b.x)+'" y="'+Math.min(a.y,b.y)+'" width="'+Math.abs(a.x-b.x)+'" height="'+Math.abs(a.y-b.y)+'" fill="rgba(0,160,255,.15)" stroke="#03a9f4" stroke-width="3"/>';
      }
      hit.innerHTML=html;
      renderPlacement();
      if(guided){
        const placing=mode==='place',isDraw=guided.mode==='draw';
        q('#geSetupStep').textContent=placing?(isDraw?'5. Place your lights':'4. Place your lights'):'4. Draw your floor plan';
        q('#geSetupHelp').textContent=placing?'Select a fixture, optionally flash it, then tap its location. Finish setup when ready.':'Drag to draw walls, add optional rooms or doors, then place your lights.';
        q('#geSetupNext').hidden=placing;
      }
      actionButton('undo').disabled=!undo.length;actionButton('redo').disabled=!redo.length;actionButton('delete').disabled=!object();
      actionButton('finish').hidden=mode!=='polygon';actionButton('finish').disabled=vertices.length<3;
      dialog.querySelectorAll('[data-ge-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.geMode===mode)));
    };
    const input=(key,label,value,type='number')=>'<label>'+label+'<input data-ge-field="'+key+'" type="'+type+'" '+(type==='number'?'step="any" ':'')+'value="'+esc(value)+'"></label>';
    const select=(key,label,value,options)=>'<label>'+label+'<select data-ge-field="'+key+'">'+options.map(v=>'<option value="'+esc(v)+'" '+(v===value?'selected':'')+'>'+esc(v)+'</option>').join('')+'</select></label>';
    const entityList=Object.keys(this._hass?.states||{}).filter(id=>/^(light|switch|binary_sensor|cover|input_boolean|scene)\./.test(id)).sort();
    const renderCheck=()=>{
      const panel=q('#geCheck');if(!checkOpen){panel.replaceChildren();return;}
      const issues=C.checkGeometryDraft(draft);
      panel.innerHTML='<strong>Plan check</strong>'+(issues.length?issues.map((issue,i)=>'<div class="ge-check-issue"><span>'+esc(issue.label)+'</span>'+(issue.fix?'<button type="button" data-ge-repair="'+i+'">'+(issue.kind==='gap'?'Join':'Remove')+'</button>':'')+'</div>').join(''):'<p>No obvious geometry problems.</p>');
      panel.querySelectorAll('[data-ge-repair]').forEach(b=>b.onclick=()=>{
        const before=clone(draft);
        if(C.repairGeometryIssue(draft,issues[Number(b.dataset.geRepair)])){selected=null;save(before);draw();inspector();}
      });
    };
    const renderPlanSettings=()=>{
      const p=draft.plan,el=q('#gePlanSettings');
      const pick=(key,label,values)=>'<label>'+label+'<select data-plan-field="'+key+'">'+values.map(v=>'<option value="'+esc(v)+'" '+(String(p[key])===String(v)?'selected':'')+'>'+esc(v)+'</option>').join('')+'</select></label>';
      const number=(key,label,min,max,step)=>'<label>'+label+'<input type="number" data-plan-field="'+key+'" value="'+esc(p[key])+'" min="'+min+'" max="'+max+'" step="'+step+'"></label>';
      const embedded=p.image?.startsWith('data:');
      el.innerHTML=pick('skin','Plan style',['default','odnetnin','pastel','tron'])+pick('appearance','Appearance',['normal','line-art'])+pick('rotation','Rotation (°)',[0,90,180,270])+number('width','Width (plan units)',1,100000,'any')+number('height','Height (plan units)',1,100000,'any')+'<small>Changing bounds does not move existing objects.</small><label>Background image URL<input type="text" data-plan-field="image" value="'+esc(embedded?'':p.image||'')+'" placeholder="'+(embedded?'Embedded image · enter URL to replace':'/local/floorplan.png')+'"></label>'+(p.image?'<button type="button" id="geRemoveImage">Remove background image</button>':'')+pick('imageFit','Image fit',['stretch','contain','cover'])+number('imageOpacity','Image opacity (0–1)',0,1,.05);
      el.querySelectorAll('[data-plan-field]').forEach(input=>input.onchange=()=>{
        const before=clone(draft),key=input.dataset.planField;let v=input.value;
        if(['width','height','rotation','imageOpacity'].includes(key)){
          v=Number(v);if(!Number.isFinite(v)||v<Number(input.min||0)||v>Number(input.max||100000))return;
        }
        if(key==='image'){
          if(!v.trim()&&embedded)return;
          const normalized=C.normalizeImportedPlan({...p,image:v.trim()});
          if(v.trim()&&!normalized.image){setMessage('Use a valid image URL or /local path.');return;}
          v=normalized.image;
        }
        p[key]=v;save(before);draw();inspector();
      });
      q('#geRemoveImage')?.addEventListener('click',()=>{const before=clone(draft);delete p.image;save(before);draw();inspector();});
    };
    const inspector=()=>{
      renderCheck();renderPlanSettings();
      const obj=object();let html='<strong>'+({walls:'Wall',openings:'Door / opening',areas:'Room',furniture:'Furniture',light:'Light',texts:'Label'}[selected?.kind]||'No object selected')+'</strong>';
      if(obj){
        const k=selected.kind;
        if(k==='walls')html+=input('x1','Start X',obj.x1)+input('y1','Start Y',obj.y1)+input('x2','End X',obj.x2)+input('y2','End Y',obj.y2)+input('thickness','Thickness',obj.thickness||8)+select('kind','Type',obj.kind||'wall',['wall','railing'])+'<label><input type="checkbox" data-ge-field="divider" '+(obj.divider?'checked':'')+'> Divider</label>';
        if(k==='areas')html+=input('name','Room name',obj.name,'text')+input('color','Fill colour',obj.color||'','text')+input('opacity','Opacity (0–1)',obj.opacity??.1)+input('borderColor','Border colour',obj.borderColor||'','text')+input('borderWidth','Border width',obj.borderWidth??1)+input('labelSize','Label size',obj.labelSize??16)+'<label><input type="checkbox" data-ge-field="showName" '+(obj.showName!==false?'checked':'')+'> Show room name</label>';
        if(k==='openings')html+=select('type','Opening type',obj.type,['door','window','passage','skylight'])+select('motion','Motion',obj.motion||'swing',['swing','slide','roll','fixed'])+input('length','Width',obj.length)+input('angle','Angle',obj.angle)+
          '<label>Door contact / cover<input type="text" list="geDoorEntities" data-ge-field="entity" value="'+esc(obj.entity)+'" placeholder="binary_sensor.door"></label><datalist id="geDoorEntities">'+entityList.filter(id=>/^(binary_sensor|cover)\./.test(id)).map(id=>'<option value="'+esc(id)+'">').join('')+'</datalist>'+
          ['invert','flipH','flipV'].map(key=>'<label><input type="checkbox" data-ge-field="'+key+'" '+(obj[key]?'checked':'')+'> '+({invert:'Invert sensor',flipH:'Mirror hinge',flipV:'Mirror swing'}[key])+'</label>').join('');
        if(k==='furniture')html+=select('type','Symbol',obj.type,[...new Set([obj.type,...Object.keys(C.EASY_FLOORPLAN_SYMBOLS),...Object.keys(draft.plan.symbols||{})])].sort())+input('w','Width',obj.w)+input('h','Depth',obj.h)+input('angle','Angle',obj.angle)+input('color','Colour',obj.color||'','text')+select('hand','Mirror',obj.hand||'right',['right','left']);
        if(k==='light')html+='<span>'+esc(this._hass?.states?.[obj.id]?.attributes?.friendly_name||obj.id)+'</span><small style="opacity:.7;overflow-wrap:anywhere">'+esc(obj.id)+'</small>'+input('x','X',obj.x)+input('y','Y',obj.y);
        if(k==='texts')html+=input('text','Text',obj.text,'text')+input('size','Size',obj.size)+input('angle','Angle',obj.angle)+input('color','Colour',obj.color||'','text');
      }
      q('#geInspector').innerHTML=html;
      q('#geInspector').querySelectorAll('[data-ge-field]').forEach(el=>el.addEventListener('change',()=>{
        const item=object(),key=el.dataset.geField;if(!item)return;
        const before=clone(draft);
        let val=el.type==='checkbox'?el.checked:el.type==='number'?Number(el.value):el.value.trim();
        if(typeof val==='number'){
          if(!Number.isFinite(val))return;
          if(['w','h','length','thickness','size'].includes(key))val=Math.max(1,Math.min(100000,val));
          if(key==='opacity')val=Math.max(0,Math.min(1,val));
        }
        if(key==='entity'&&val&&!/^(binary_sensor|cover)\.[a-z0-9_]+$/.test(val)){setMessage('Use a binary_sensor or cover entity ID.');inspector();return;}
        if(['color','borderColor'].includes(key)&&val&&!/^(#[0-9a-f]{3,8}|[a-z]{1,24}|(?:rgb|rgba|hsl|hsla)\([\d\s.,%+-]+\))$/i.test(val)){setMessage('Use a hex or ordinary CSS colour.');inspector();return;}
        item[key]=val||((key==='entity'||key==='color')?undefined:val);
        if(selected.kind==='light'&&['x','y'].includes(key))delete item.placementPending;
        if(selected.kind==='openings'&&['entity','type','motion','invert'].includes(key))item.open=item.type==='passage'||(item.type==='door'&&item.motion==='swing'&&!item.entity&&!item.invert);
        save(before);draw();inspector();
      }));
    };
    const settings=()=>{
      q('#geToolSettings').innerHTML=mode==='furniture'?'<label>New symbol<select id="geFurniture">'+[...new Set([...Object.keys(C.EASY_FLOORPLAN_SYMBOLS),...Object.keys(draft.plan.symbols||{})])].sort().map(v=>'<option '+(v==='sofa'?'selected':'')+' value="'+esc(v)+'">'+esc(v)+'</option>').join('')+'</select></label>':
        mode==='light'?'<label>Light entity<input id="geLight" list="geLightEntities" placeholder="light.living_room"></label><datalist id="geLightEntities">'+entityList.filter(id=>/^light\./.test(id)).map(id=>'<option value="'+esc(id)+'">').join('')+'</datalist>':'';
      setMessage(toolModes[mode]);draw();inspector();
    };
    const finishRoom=()=>{
      if(vertices.length<3)return;const before=clone(draft);
      draft.plan.areas.push({points:clone(vertices),name:'Room',showName:true,labelSize:16,opacity:.1,borderWidth:1});
      selected={kind:'areas',index:draft.plan.areas.length-1};vertices=[];save(before);draw();inspector();
    };
    const addAt=p=>{
      const before=clone(draft);
      if(mode==='door'){
        const at=doorAt(p);if(!at){setMessage('Tap closer to a wall.');return;}
        draft.plan.openings.push({...at,type:'door',motion:'swing',open:true,flipH:false,flipV:false,invert:false});
        selected={kind:'openings',index:draft.plan.openings.length-1};
      }else if(mode==='furniture'){
        const type=q('#geFurniture').value;draft.plan.furniture.push({...p,type,w:100,h:65,angle:0});selected={kind:'furniture',index:draft.plan.furniture.length-1};
      }else if(mode==='label'){
        draft.plan.texts.push({...p,text:'Label',size:16,angle:0});selected={kind:'texts',index:draft.plan.texts.length-1};
      }else if(mode==='light'){
        const id=q('#geLight').value.trim();if(!/^light\.[a-z0-9_]+$/.test(id)){setMessage('Choose or enter a light entity ID first.');return;}
        let index=draft.lights.findIndex(v=>v.id===id);
        if(index<0){index=draft.lights.length;draft.lights.push({id,...p});}else C.placeGeometryLight(draft,id,p);
        selected={kind:'light',index};
      }else if(mode==='place'){
        if(!C.placeGeometryLight(draft,placementId,p)){setMessage('Choose a light first.');return;}
        selected={kind:'light',index:draft.lights.findIndex(l=>l.id===placementId)};
        placementId=C.geometryPlacementQueue(draft)[0]||'';
      }
      save(before);draw();inspector();
    };
    svg.addEventListener('pointerdown',e=>{
      if(drag||pan)return;
      if(mode==='pan'||e.button===1||e.ctrlKey||e.metaKey){
        e.preventDefault();pan={id:e.pointerId,x:e.clientX,y:e.clientY,left:workspace.scrollLeft,top:workspace.scrollTop};
        svg.setPointerCapture(e.pointerId);return;
      }
      if(e.button!==0)return;e.preventDefault();
      const p=point(e),at=snap(p,mode==='wall');
      if(mode==='polygon'){vertices.push(at);draw();return;}
      if(['door','furniture','label','light','place'].includes(mode)){addAt(at);return;}
      if(mode==='wall'||mode==='room'){
        drag={id:e.pointerId,draw:mode,start:at,end:at,before:clone(draft)};svg.setPointerCapture(e.pointerId);draw();return;
      }
      const target=e.target.closest('[data-ge-kind]');
      if(!target){selected=null;draw();inspector();return;}
      selected={kind:target.dataset.geKind,index:Number(target.dataset.geIndex)};
      const obj=object();if(!obj)return;
      drag={id:e.pointerId,start:p,before:clone(draft),original:clone(obj),handle:target.dataset.geHandle};
      svg.setPointerCapture(e.pointerId);draw();inspector();
    });
    svg.addEventListener('pointermove',e=>{
      if(pan?.id===e.pointerId){e.preventDefault();workspace.scrollLeft=pan.left+pan.x-e.clientX;workspace.scrollTop=pan.top+pan.y-e.clientY;return;}
      if(!drag||drag.id!==e.pointerId)return;e.preventDefault();
      const p=point(e);
      if(drag.draw){drag.end=snap(p,drag.draw==='wall');draw();return;}
      const o=object(),v=drag.original;if(!o)return;
      const dx=p.x-drag.start.x,dy=p.y-drag.start.y;
      if(selected.kind==='walls'){
        if(drag.handle!==undefined){const n=drag.handle,at=snap({x:v['x'+n]+dx,y:v['y'+n]+dy},true);o['x'+n]=at.x;o['y'+n]=at.y;}
        else{const a=snap({x:v.x1+dx,y:v.y1+dy});o.x1=a.x;o.y1=a.y;o.x2=v.x2+a.x-v.x1;o.y2=v.y2+a.y-v.y1;}
      }else if(selected.kind==='areas'){
        if(drag.handle!==undefined){const i=Number(drag.handle);o.points=clone(v.points);o.points[i]=snap({x:v.points[i].x+dx,y:v.points[i].y+dy});}
        else o.points=v.points.map(t=>({x:t.x+dx,y:t.y+dy}));
      }else{
        const at=snap({x:v.x+dx,y:v.y+dy});
        if(selected.kind==='openings'){const placement=doorAt(at,v.length);Object.assign(o,placement||at);}
        else Object.assign(o,at);
      }
      draw();
    });
    const end=(e,cancel=false)=>{
      if(pan?.id===e.pointerId){pan=null;try{svg.releasePointerCapture(e.pointerId);}catch(_){}return;}
      if(!drag||drag.id!==e.pointerId)return;
      const d=drag;drag=null;
      if(cancel)draft=d.before;
      else if(d.draw){
        const a=d.start,b=d.end;
        if(d.draw==='wall'&&Math.hypot(a.x-b.x,a.y-b.y)>1){draft.plan.walls.push({x1:a.x,y1:a.y,x2:b.x,y2:b.y,kind:'wall'});selected={kind:'walls',index:draft.plan.walls.length-1};}
        if(d.draw==='room'&&Math.abs(a.x-b.x)>1&&Math.abs(a.y-b.y)>1){draft.plan.areas.push({name:'Room',points:[a,{x:b.x,y:a.y},b,{x:a.x,y:b.y}],showName:true,labelSize:16,opacity:.1,borderWidth:1});selected={kind:'areas',index:draft.plan.areas.length-1};}
      }
      if(!cancel){
        const obj=object();
        if(!d.draw&&selected?.kind==='light'&&obj&&(obj.x!==d.original.x||obj.y!==d.original.y))delete obj.placementPending;
        save(d.before);
      }
      try{svg.releasePointerCapture(e.pointerId)}catch(_){}
      draw();inspector();
    };
    svg.addEventListener('pointerup',e=>end(e));svg.addEventListener('pointercancel',e=>end(e,true));svg.addEventListener('lostpointercapture',e=>end(e,true));
    dialog.querySelectorAll('[data-ge-mode]').forEach(b=>b.addEventListener('click',()=>{mode=b.dataset.geMode;vertices=[];selected=null;settings();}));
    if(guided)q('#geSetupNext').onclick=()=>{mode='place';vertices=[];selected=null;settings();};
    const run=action=>{
      if(action==='zoom-in'){setZoom(zoom*1.25);return;}
      if(action==='zoom-out'){setZoom(zoom/1.25);return;}
      if(action==='fit'){setZoom(1);return;}
      if(action==='check'){checkOpen=!checkOpen;renderCheck();return;}
      if(action==='cancel'){dialog.close();return;}
      if(action==='apply'){
        const remaining=C.geometryPlacementQueue(draft).length;
        if(remaining&&!window.confirm(remaining+' light(s) still have approximate grid positions. Apply anyway?'))return;
        try{this._config=C.geometryEditorConfig(draft,baseConfig);dialog.close();this._fireConfigChanged();this._render();}
        catch(err){setMessage(String(err.message||err));}
        return;
      }
      if(action==='finish'){finishRoom();return;}
      if(action==='undo'&&undo.length){redo.push(clone(draft));draft=undo.pop();selected=null;vertices=[];}
      if(action==='redo'&&redo.length){undo.push(clone(draft));draft=redo.pop();selected=null;vertices=[];}
      if(action==='delete'&&object()){const before=clone(draft);getList(selected.kind).splice(selected.index,1);selected=null;save(before);}
      draw();inspector();
    };
    dialog.querySelectorAll('[data-ge-action]').forEach(b=>b.addEventListener('click',()=>run(b.dataset.geAction)));
    dialog.addEventListener('keydown',e=>{
      e.stopPropagation();
      if(['INPUT','SELECT','TEXTAREA'].includes(e.target.tagName))return;
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();run(e.shiftKey?'redo':'undo');}
      else if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='y'){e.preventDefault();run('redo');}
      else if(e.key==='Delete'){e.preventDefault();run('delete');}
    });
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    settings();dialog.showModal();
  }

  _attachEasyFloorplanImporter() {
    const root=this.shadowRoot, byId=id=>root.getElementById(id);
    const dashboard=byId('efpDashboard'),cards=byId('efpCard'),floors=byId('efpFloor'),status=byId('efpStatus'),apply=byId('efpApply');
    if(!dashboard||!cards||!floors||!status||!apply)return;
    dashboard.value=window.location.pathname.split('/').filter(Boolean)[0]||'lovelace';
    let sources=[],choices=[],candidate=null;
    const option=(select,label,value)=>{const o=document.createElement('option');o.textContent=label;o.value=value;select.appendChild(o);};
    const clear=()=>{sources=[];choices=[];candidate=null;cards.replaceChildren();floors.replaceChildren();cards.disabled=true;floors.disabled=true;apply.disabled=true;};
    const preview=()=>{
      candidate=null;apply.disabled=true;
      try {
        const source=sources[Number(cards.value)]?.config, floor=choices[Number(floors.value)];
        if(!source||!floor)return;
        const result=SpatialLightColorCard.importEasyFloorplan(source,floor.id,this._config);
        const c=result.config,p=c.floorplan_geometry;
        candidate=c;
        status.textContent=c.entities.length+' controllable/supported entities, '+c.canvas_elements.length+' sensor badges, '+p.walls.length+' walls, '+p.furniture.length+' furniture pieces, '+p.areas.length+' areas.'+(result.duplicates?' '+result.duplicates+' duplicate placements skipped.':'')+' Basic 2D appearance only; other source features and actions are not imported. Replaces existing light positions, canvas elements and glow walls.';
        apply.disabled=false;
      }catch(err){status.textContent=String(err.message||err);}
    };
    const chooseCard=()=>{
      floors.replaceChildren();choices=[];floors.disabled=true;candidate=null;apply.disabled=true;
      try {
        const source=sources[Number(cards.value)]?.config;
        if(!source)return;
        choices=SpatialLightColorCard.easyFloorplanFloors(source);
        choices.forEach((f,i)=>option(floors,f.name||f.id||'Floor '+(i+1),i));
        const index=choices.findIndex(f=>f.id===source.defaultFloor);
        if(index>=0)floors.value=String(index);
        floors.disabled=!choices.length;preview();
      }catch(err){status.textContent=String(err.message||err);}
    };
    const load=raw=>{
      clear();
      sources=SpatialLightColorCard.findEasyFloorplanCards(raw);
      if(!sources.length){status.textContent='No Easy Floorplan cards found.';return;}
      sources.forEach((c,i)=>option(cards,c.label,i));cards.disabled=false;chooseCard();
    };
    cards.addEventListener('change',chooseCard);floors.addEventListener('change',preview);
    byId('efpLoadJson').addEventListener('click',()=>{try{load(JSON.parse(byId('efpJson').value));}catch(err){clear();status.textContent='Invalid JSON: '+String(err.message||err);}});
    byId('efpLoadDashboard').addEventListener('click',async()=>{
      const button=byId('efpLoadDashboard');
      button.disabled=true;clear();status.textContent='Reading dashboard…';
      try {
        if(!this._hass?.callWS)throw Error('Home Assistant connection unavailable.');
        const path=dashboard.value.trim().replace(/^\/+|\/+$/g,'');
        let raw;
        try {raw=await this._hass.callWS({type:'lovelace/config',...(path?{url_path:path}:{})});}
        catch(err){if(path==='lovelace')raw=await this._hass.callWS({type:'lovelace/config'});else throw err;}
        if(!button.isConnected)return;
        load(raw);
      }catch(err){if(button.isConnected)status.textContent='Could not read dashboard: '+String(err.message||err);}
      finally{button.disabled=false;}
    });
    apply.addEventListener('click',()=>{
      if(!candidate)return;
      if(!window.confirm('Replace this card’s existing entity layout, background, canvas elements and glow walls with the selected floor? The source dashboard will not change.'))return;
      this._config=candidate;this._fireConfigChanged();this._render();
    });
    byId('efpRemove')?.addEventListener('click',()=>{
      delete this._config.floorplan_geometry;this._fireConfigChanged();this._render();
    });
  }

  _parsePairs(raw,min,minX,maxX,minY,maxY) {
    const rows=raw.trim().split(/\n+/).filter(v=>v.trim()).map(line=>line.trim().split(/[\s,]+/));
    if(rows.length<min||rows.length>500||rows.some(a=>a.length!==2||!a.every(v=>v!==''&&Number.isFinite(Number(v)))))throw Error('Enter at least '+min+' coordinate pairs, one per line.');
    const points=rows.map(a=>a.map(Number));
    if(points.some(([x,y])=>x<minX||x>maxX||y<minY||y>maxY))throw Error('Values must be within '+minX+'–'+maxX+' and '+minY+'–'+maxY+'.');
    return points;
  }

  _editScenePreviews() {
    const root=this.shadowRoot,C=SpatialLightColorCard,esc=v=>this._esc(v??'');
    if(root.querySelector('dialog[open]'))return;
    const draft=Object.entries(C.normalizeScenePreviews(this._config.scene_previews)).map(([scene,colors])=>({scene,colors:[...colors]}));
    const dialog=document.createElement('dialog');dialog.className='setup-dialog collection-dialog';dialog.setAttribute('aria-label','Custom scene previews');
    dialog.innerHTML='<div class="setup-top"><strong>Custom scene previews</strong><button type="button" data-close-preview aria-label="Close">×</button></div><p class="setup-description">These colors are a visual hint only. They never alter the scene itself. Useful for Hue and other integrations that do not publish their saved palette.</p><datalist id="previewScenes">'+Object.keys(this._hass?.states||{}).filter(id=>id.startsWith('scene.')).map(id=>'<option value="'+esc(id)+'">').join('')+'</datalist><div class="setup-fields" id="previewRows"></div><p class="setup-message" role="status" id="previewError"></p><div class="setup-bottom"><button type="button" data-close-preview>Cancel</button><button type="button" class="setup-primary" id="previewApply">Apply</button></div>';
    root.append(dialog);
    const rows=dialog.querySelector('#previewRows'),error=dialog.querySelector('#previewError');
    const render=()=>{
      rows.innerHTML=draft.map((p,i)=>'<div class="collection-block"><div class="setup-top"><strong>Scene preview</strong><button type="button" data-remove-preview="'+i+'">Remove</button></div><label>Scene<input data-preview-scene="'+i+'" list="previewScenes" value="'+esc(p.scene)+'" placeholder="scene.movie_night"></label><div class="preview-color-row">'+p.colors.map((c,j)=>'<div class="preview-color-item"><input type="color" data-preview-color="'+i+':'+j+'" value="'+esc(c)+'" aria-label="Swatch '+(j+1)+'"><button type="button" data-remove-color="'+i+':'+j+'" aria-label="Remove swatch '+(j+1)+'">×</button></div>').join('')+'<button type="button" data-add-preview-color="'+i+'" '+(p.colors.length>=12?'disabled':'')+'>+ Color</button></div></div>').join('')+'<button type="button" id="addScenePreview">+ Add scene preview</button>';
      rows.querySelector('#addScenePreview').onclick=()=>{draft.push({scene:'',colors:['#ffb05e','#8b6cff']});render();};
      rows.querySelectorAll('[data-preview-scene]').forEach(el=>el.oninput=()=>draft[Number(el.dataset.previewScene)].scene=el.value);
      rows.querySelectorAll('[data-preview-color]').forEach(el=>el.oninput=()=>{const [i,j]=el.dataset.previewColor.split(':').map(Number);draft[i].colors[j]=el.value;});
      rows.querySelectorAll('[data-remove-preview]').forEach(el=>el.onclick=()=>{draft.splice(Number(el.dataset.removePreview),1);render();});
      rows.querySelectorAll('[data-remove-color]').forEach(el=>el.onclick=()=>{const [i,j]=el.dataset.removeColor.split(':').map(Number);draft[i].colors.splice(j,1);render();});
      rows.querySelectorAll('[data-add-preview-color]').forEach(el=>el.onclick=()=>{const p=draft[Number(el.dataset.addPreviewColor)];if(p.colors.length<12){p.colors.push('#ffffff');render();}});
    };
    dialog.querySelector('#previewApply').onclick=()=>{
      const raw=Object.fromEntries(draft.map(p=>[p.scene.trim(),p.colors]));
      const clean=C.normalizeScenePreviews(raw);
      if(Object.keys(clean).length!==draft.length){error.textContent='Choose a different valid scene entity and at least one color for each preview.';return;}
      if(Object.keys(clean).length)this._config.scene_previews=clean;else delete this._config.scene_previews;
      dialog.close();this._fireConfigChanged();this._render();
    };
    dialog.querySelectorAll('[data-close-preview]').forEach(b=>b.onclick=()=>dialog.close());
    dialog.addEventListener('keydown',e=>e.stopPropagation());dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    render();dialog.showModal();
  }

  _editAdvancedCollection(key) {
    const C=SpatialLightColorCard,root=this.shadowRoot,esc=v=>this._esc(v??'');
    if(root.querySelector('dialog[open]'))return;
    const kinds={
      group_presets:['Lighting combinations','Card-local presets for an exact selection of at least two configured lights. Capture current states or specify values below.'],
      scene_members:['Custom scene membership','Specify the actual lights affected by a scene when the integration does not report them. Native HA scene membership always takes precedence.'],
      selection_zones:['Custom selection zones','Invisible polygonal zones use percentages of the canvas. For visually drawn room polygons, use Edit floor plan.'],
      group_selection_exclusions:['Protected lights','These lights are excluded from group commands but can still be selected individually.']
    };
    if(!Object.hasOwn(kinds,key))return;
    const raw=this._config[key],states=this._hass?.states||{};
    const hex=rgb=>Array.isArray(rgb)&&rgb.length===3?'#'+rgb.map(v=>Math.max(0,Math.min(255,Math.round(Number(v)||0))).toString(16).padStart(2,'0')).join(''):'';
    const stateRow=(id,v={})=>({id,state:v.state==='off'?'off':'on',brightness:v.brightness??'',rgb:hex(v.rgb_color),kelvin:v.color_temp_kelvin??''});
    const capture=id=>{
      const st=states[id],a=st?.attributes||{};
      if(!st||!['on','off'].includes(st.state))return stateRow(id);
      return stateRow(id,{state:st.state,brightness:a.brightness,rgb_color:a.color_mode==='color_temp'?null:a.rgb_color,color_temp_kelvin:a.color_mode==='color_temp'?a.color_temp_kelvin:null});
    };
    let draft=key==='group_presets'?(Array.isArray(raw)?raw:[]).map(p=>({name:p.name||'',lights:Object.entries(p.states||{}).map(([id,v])=>stateRow(id,v))})):
      key==='scene_members'?Object.entries(raw||{}).map(([scene,ids])=>({scene,lights:Array.isArray(ids)?[...ids]:[]})):
      key==='selection_zones'?(Array.isArray(raw)?raw:[]).map(z=>({name:z.name||'',points:(z.points||[]).map(p=>Array.isArray(p)?p.join(', '):p.x+', '+p.y).join('\n')})):
      Array.isArray(raw)?[...raw]:[];
    const known=Object.keys(states).filter(id=>id.startsWith('light.')).sort(),configured=(this._config.entities||[]).filter(id=>id.startsWith('light.'));
    const options=ids=>ids.map(id=>'<option value="'+esc(id)+'">'+esc(this._getEntityName(id))+' ('+esc(id)+')</option>').join('');
    const picker=(ids,id)=>'<div class="two-col"><select id="'+id+'"><option value="">Choose a light…</option>'+options(ids)+'</select><button type="button" data-add-light="'+id+'">Add light</button></div>';
    const dialog=document.createElement('dialog');dialog.className='setup-dialog collection-dialog';dialog.setAttribute('aria-label',kinds[key][0]);
    dialog.innerHTML='<div class="setup-top"><strong>'+kinds[key][0]+'</strong><button type="button" data-collection-close aria-label="Close">×</button></div><p class="setup-description">'+kinds[key][1]+'</p><div class="setup-fields" id="collectionRows"></div><p role="status" id="collectionError" class="setup-message"></p><div class="setup-bottom"><button type="button" data-collection-close>Cancel</button><button type="button" class="setup-primary" id="collectionApply">Apply</button></div>';
    root.appendChild(dialog);
    const q=id=>dialog.querySelector(id),rows=q('#collectionRows'),message=q('#collectionError');
    const pointPreview=raw=>{
      try{const pts=this._parsePairs(raw,3,0,100,0,100);return '<svg viewBox="0 0 100 100" width="100" height="100" style="border:1px solid var(--divider-color,#888)"><polygon points="'+pts.map(p=>p.join(',')).join(' ')+'" fill="rgba(3,169,244,.18)" stroke="#03a9f4" stroke-width="1"/></svg>';}catch(_){return '';}
    };
    const input=(label,i,field,v,type='text',extra='')=>'<label>'+label+'<input type="'+type+'" data-row="'+i+'" data-field="'+field+'" value="'+esc(v)+'" '+extra+'></label>';
    const render=()=>{
      message.textContent='';
      if(key==='group_selection_exclusions'){
        rows.innerHTML=draft.map((id,i)=>'<div class="collection-member">'+esc(this._getEntityName(id))+' <small>'+esc(id)+'</small><button type="button" data-remove-row="'+i+'">Remove</button></div>').join('')+picker(known.filter(id=>!draft.includes(id)),'exclude');
      }else{
        rows.innerHTML=draft.map((p,i)=>{
          let content='<div class="collection-block"><div class="setup-top"><strong>'+(i+1)+'. '+(key==='group_presets'?'Combination':key==='scene_members'?'Scene':'Zone')+'</strong><button type="button" data-remove-row="'+i+'">Remove</button></div>';
          if(key==='selection_zones'){
            content+=input('Name',i,'name',p.name)+'<label>Polygon points (x%, y%)<textarea data-row="'+i+'" data-field="points" rows="4">'+esc(p.points)+'</textarea></label><div data-zone-preview="'+i+'">'+pointPreview(p.points)+'</div>';
          }else if(key==='scene_members'){
            content+=input('Scene entity',i,'scene',p.scene,'text','list="collectionScenes" placeholder="scene.evening"');
            content+=p.lights.map((id,j)=>'<div class="collection-member">'+esc(this._getEntityName(id))+' <small>'+esc(id)+'</small><button type="button" data-remove-member="'+i+':'+j+'">Remove</button></div>').join('');
            content+=picker(known.filter(id=>!p.lights.includes(id)),'row'+i);
          }else{
            content+=input('Name',i,'name',p.name);
            content+=p.lights.map((l,j)=>{
              const a=' data-row="'+i+'" data-member="'+j+'" data-field="',on=l.state==='on';
              return '<div class="collection-member combination-member"><div class="setup-top"><strong>'+esc(this._getEntityName(l.id))+'</strong><button type="button" data-remove-member="'+i+':'+j+'">Remove</button></div><small>'+esc(l.id)+'</small>'+
                '<label>Power<select'+a+'state"><option value="on" '+(on?'selected':'')+'>On</option><option value="off" '+(!on?'selected':'')+'>Off</option></select></label>'+
                '<div data-combo-on="'+i+':'+j+'" '+(!on?'hidden':'')+'><label>Brightness (1–255)<input type="number" min="1" max="255" '+a+'brightness" value="'+esc(l.brightness)+'" placeholder="Unchanged"></label><label>RGB color (hex)<input '+a+'rgb" value="'+esc(l.rgb)+'" placeholder="Unchanged"></label><label>Color temperature (K)<input type="number" min="1000" max="40000" '+a+'kelvin" value="'+esc(l.kelvin)+'" placeholder="Unchanged"></label><small>Specify color or temperature, not both.</small></div></div>';
            }).join('');
            content+=picker(configured.filter(id=>!p.lights.some(l=>l.id===id)),'row'+i)+'<button type="button" data-capture-row="'+i+'">Capture current light states</button>';
          }
          return content+'</div>';
        }).join('')+'<button type="button" id="collectionAdd">+ Add '+(key==='group_presets'?'combination':key==='scene_members'?'scene mapping':'zone')+'</button>';
        if(key==='scene_members')rows.insertAdjacentHTML('beforeend','<datalist id="collectionScenes">'+Object.keys(states).filter(id=>id.startsWith('scene.')).map(id=>'<option value="'+esc(id)+'">').join('')+'</datalist>');
      }
      q('#collectionAdd')?.addEventListener('click',()=>{
        draft.push(key==='group_presets'?{name:'New combination',lights:[]}:key==='scene_members'?{scene:'',lights:[]}:{name:'New zone',points:'10, 10\n50, 10\n50, 50\n10, 50'});render();
      });
      rows.querySelectorAll('[data-remove-row]').forEach(b=>b.onclick=()=>{draft.splice(Number(b.dataset.removeRow),1);render();});
      rows.querySelectorAll('[data-remove-member]').forEach(b=>b.onclick=()=>{const [i,j]=b.dataset.removeMember.split(':').map(Number);draft[i].lights.splice(j,1);render();});
      rows.querySelectorAll('[data-add-light]').forEach(b=>b.onclick=()=>{
        const pickerId=b.dataset.addLight,id=q('#'+pickerId).value;if(!id)return;
        if(key==='group_selection_exclusions')draft.push(id);else{const p=draft[Number(pickerId.slice(3))];p.lights.push(key==='group_presets'?capture(id):id);}render();
      });
      rows.querySelectorAll('[data-capture-row]').forEach(b=>b.onclick=()=>{const p=draft[Number(b.dataset.captureRow)];p.lights=p.lights.map(l=>capture(l.id));render();});
      rows.querySelectorAll('[data-row][data-field]').forEach(el=>{
        const change=()=>{
          const i=Number(el.dataset.row),j=el.dataset.member,field=el.dataset.field,obj=j==null?draft[i]:draft[i].lights[Number(j)];
          obj[field]=el.value;
          if(field==='points')q('[data-zone-preview="'+i+'"]').innerHTML=pointPreview(el.value);
          if(field==='state')q('[data-combo-on="'+i+':'+j+'"]').hidden=el.value!=='on';
        };
        el.addEventListener('input',change);el.addEventListener('change',change);
      });
    };
    q('#collectionApply').onclick=()=>{
      try{
        let value;
        if(key==='group_presets'){
          value=draft.map((p,i)=>{
            if(!p.name.trim()||p.lights.length<2)throw Error('Combination '+(i+1)+' needs a name and at least two lights.');
            return {name:p.name.trim(),states:Object.fromEntries(p.lights.map(l=>{
              const st={state:l.state};
              if(l.state==='on'){
                if(String(l.brightness).trim())st.brightness=Number(l.brightness);
                if(String(l.kelvin).trim())st.color_temp_kelvin=Number(l.kelvin);
                if(l.rgb.trim()){if(!/^#[0-9a-f]{6}$/i.test(l.rgb.trim()))throw Error('Use a six-digit hex color such as #ffcc88.');st.rgb_color=l.rgb.trim().slice(1).match(/../g).map(v=>parseInt(v,16));}
              }
              return [l.id,st];
            }))};
          });
          if(C.prototype._normalizeGroupPresets(value,configured).length!==value.length)throw Error('Every combination must use configured lights and valid brightness/color values (color or temperature, not both).');
        }else if(key==='scene_members'){
          if(draft.some(p=>!/^scene\.[a-z0-9_]+$/.test(p.scene.trim())||!p.lights.length))throw Error('Each mapping needs a scene entity and at least one light.');
          value=Object.fromEntries(draft.map(p=>[p.scene.trim(),p.lights]));
          if(Object.keys(value).length!==draft.length)throw Error('Each scene may only be mapped once.');
        }else if(key==='selection_zones'){
          value=draft.map(p=>({name:p.name.trim(),points:this._parsePairs(p.points,3,0,100,0,100)}));
        }else value=draft;
        if(Array.isArray(value)?value.length:Object.keys(value).length)this._config[key]=value;else delete this._config[key];
        dialog.close();this._fireConfigChanged();this._render();
      }catch(err){message.textContent=String(err.message||err);}
    };
    dialog.querySelectorAll('[data-collection-close]').forEach(b=>b.onclick=()=>dialog.close());
    dialog.addEventListener('keydown',e=>e.stopPropagation());
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});render();dialog.showModal();
  }

  _attachEditorListeners() {
    const root = this.shadowRoot;
    this._attachEasyFloorplanImporter();
    root.getElementById('openSetupWizard')?.addEventListener('click',()=>{this._setupOffered=true;this._openSetupWizard();});
    root.getElementById('skipSetupWizard')?.addEventListener('click',()=>{this._setupOffered=true;delete this._config.setup_pending;this._fireConfigChanged();this._render();});
    root.getElementById('quickPlaceLights')?.addEventListener('click',()=>this._openGeometryEditor('place'));
    root.getElementById('quickEditPlan')?.addEventListener('click',()=>this._openGeometryEditor());
    root.querySelectorAll('[data-edit-collection]').forEach(b=>b.onclick=()=>this._editAdvancedCollection(b.dataset.editCollection));
    root.getElementById('editScenePreviews')?.addEventListener('click',()=>this._editScenePreviews());
    root.getElementById('openGeometryEditor')?.addEventListener('click',()=>this._openGeometryEditor());

    const search=root.getElementById('settingsSearch');
    if(search){
      search.addEventListener('input',()=>this._filterSettings(search.value));
      search.addEventListener('keydown',e=>{if(e.key==='Escape'&&search.value){e.preventDefault();e.stopPropagation();search.value='';this._filterSettings('');}});
    }

    // Section collapse
    root.querySelectorAll('.section-header').forEach(h => {
      h.addEventListener('click', () => h.closest('.section').classList.toggle('collapsed'));
    });

    // --- Edit Positions toggle ---
    const editPosSwitch = root.getElementById('cfgEditPositions');
    if (editPosSwitch) {
      editPosSwitch.addEventListener('change', () => {
        // Pure editor state + broadcast — deliberately no _fireConfigChanged:
        // toggling edit mode is not a config change, and writing it into the
        // config is how it used to leak into saved dashboards.
        this._editPositionsActive = editPosSwitch.checked;
        window.dispatchEvent(new CustomEvent('spatial-card-edit-mode', {
          detail: { editorId: this._editorId, active: this._editPositionsActive },
        }));
        this._render();
      });
    }

    // --- Undo/Redo buttons ---
    const undoBtn = root.getElementById('undoPositionsBtn');
    const redoBtn = root.getElementById('redoPositionsBtn');
    if (undoBtn) {
      undoBtn.addEventListener('click', () => this._undoPositions());
    }
    if (redoBtn) {
      redoBtn.addEventListener('click', () => this._redoPositions());
    }

    // --- Rearrange button ---
    const rearrangeBtn = root.getElementById('rearrangeBtn');
    if (rearrangeBtn) {
      rearrangeBtn.addEventListener('click', () => {
        const entities = this._config.entities || [];
        if (entities.length === 0) return;
        this._pushPositionHistory();
        const cols = Math.ceil(Math.sqrt(entities.length * 1.5));
        const rows = Math.ceil(entities.length / cols);
        const spacing = 100 / (cols + 1);
        const newPositions = {};
        entities.forEach((entity, idx) => {
          const col = idx % cols;
          const row = Math.floor(idx / cols);
          newPositions[entity] = {
            x: spacing * (col + 1),
            y: (100 / (rows + 1)) * (row + 1),
          };
        });
        this._config.positions = newPositions;
        this._fireConfigChanged();
      });
    }

    // --- Snap to grid ---
    const snapBtn = root.getElementById('snapToGridBtn');
    if (snapBtn) {
      snapBtn.addEventListener('click', () => {
        const entities = this._config.entities || [];
        if (entities.length === 0) return;
        this._pushPositionHistory();
        const positions = this._config.positions || {};
        const gridSize = this._config.grid_size || 25;
        const canvasHeight = this._config.canvas_height || 450;
        // Estimate canvas width from the editor panel width, falling back to a typical card width (450px)
        const editorWidth = root.host ? root.host.offsetWidth : 0;
        const canvasWidth = editorWidth > 0 ? editorWidth : 450;
        const newPositions = {};
        entities.forEach((entity) => {
          const pos = positions[entity];
          if (!pos) {
            newPositions[entity] = { x: 50, y: 50 };
            return;
          }
          const px = (pos.x / 100) * canvasWidth;
          const py = (pos.y / 100) * canvasHeight;
          const sx = Math.round(px / gridSize) * gridSize;
          const sy = Math.round(py / gridSize) * gridSize;
          newPositions[entity] = {
            x: Math.max(0, Math.min(100, (sx / canvasWidth) * 100)),
            y: Math.max(0, Math.min(100, (sy / canvasHeight) * 100)),
          };
        });
        this._config.positions = newPositions;
        this._fireConfigChanged();
      });
    }

    // --- Entity expand/collapse ---
    const toggleExpand = (entityItem) => {
      const entity = entityItem.dataset.entity;
      this._expandedEntity = (this._expandedEntity === entity) ? null : entity;
      root.querySelectorAll('.entity-item').forEach(item => {
        item.classList.toggle('expanded', item.dataset.entity === this._expandedEntity);
      });
    };
    root.querySelectorAll('.entity-main').forEach(main => {
      main.addEventListener('click', (e) => {
        if (e.target.closest('.entity-btn')) return;
        toggleExpand(main.closest('.entity-item'));
      });
    });
    root.querySelectorAll('.entity-item .entity-btn.expand').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleExpand(btn.closest('.entity-item'));
      });
    });

    // --- Entity remove ---
    root.querySelectorAll('.entity-item .entity-btn.remove').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = parseInt(btn.dataset.index, 10);
        const entity = this._config.entities[idx];
        this._config.entities.splice(idx, 1);
        if (this._config.positions) delete this._config.positions[entity];
        if (this._config.size_overrides) delete this._config.size_overrides[entity];
        if (this._config.icon_only_overrides) delete this._config.icon_only_overrides[entity];
        if (this._config.label_overrides) delete this._config.label_overrides[entity];
        if (this._config.color_overrides) delete this._config.color_overrides[entity];
        if (this._config.icon_rotation_overrides) delete this._config.icon_rotation_overrides[entity];
        if (this._config.icon_mirror_overrides) delete this._config.icon_mirror_overrides[entity];
        if (this._config.glow_overrides) delete this._config.glow_overrides[entity];
        if (this._config.style_overrides) delete this._config.style_overrides[entity];
        if (this._expandedEntity === entity) this._expandedEntity = null;
        this._fireConfigChanged();
        this._render();
      });
    });

    // --- Add entity picker ---
    const addPicker = root.getElementById('addEntityPicker');
    if (addPicker) {
      // Listen on both the picker and via event delegation for value-changed
      const handleAdd = (val) => {
        if (val && !(this._config.entities || []).includes(val)) {
          if (!this._config.entities) this._config.entities = [];
          this._config.entities.push(val);
          this._fireConfigChanged();
          this._render();
        }
      };
      addPicker.addEventListener('value-changed', (ev) => {
        handleAdd(ev.detail && ev.detail.value);
      });
      addPicker.addEventListener('change', () => {
        handleAdd(addPicker.value);
      });
    }

    // --- Per-entity overrides ---
    root.querySelectorAll('[data-group-exclude]').forEach(el=>el.addEventListener('change',()=>{
      const ids=new Set(this._config.group_selection_exclusions||[]);
      if(el.checked)ids.add(el.dataset.groupExclude);else ids.delete(el.dataset.groupExclude);
      this._config.group_selection_exclusions=[...ids];this._fireConfigChanged();
    }));
    root.querySelectorAll('.entity-overrides input[data-key="label"]').forEach(inp => {
      this._bindEntityOverride(inp, (entity, val) => {
        if (!this._config.label_overrides) this._config.label_overrides = {};
        if (val) { this._config.label_overrides[entity] = val; }
        else { delete this._config.label_overrides[entity]; }
      });
    });

    root.querySelectorAll('.entity-overrides input[data-key="size"]').forEach(inp => {
      this._bindEntityOverride(inp, (entity, val) => {
        if (!this._config.size_overrides) this._config.size_overrides = {};
        const num = parseInt(val, 10);
        if (Number.isFinite(num) && num > 0) { this._config.size_overrides[entity] = num; }
        else { delete this._config.size_overrides[entity]; }
      });
    });

    root.querySelectorAll('.entity-overrides input[data-key="color_on"]').forEach(inp => {
      this._bindEntityOverride(inp, (entity, val) => {
        if (!this._config.color_overrides) this._config.color_overrides = {};
        const existing = this._config.color_overrides[entity];
        const cur = (existing && typeof existing === 'object') ? existing : {};
        if (val) { cur.state_on = val; } else { delete cur.state_on; }
        if (cur.state_on || cur.state_off) { this._config.color_overrides[entity] = cur; }
        else { delete this._config.color_overrides[entity]; }
        const preview = root.querySelector(`.color-preview[data-entity="${entity}"][data-state="on"]`);
        if (preview) preview.style.background = val || 'transparent';
      });
    });

    root.querySelectorAll('.entity-overrides input[data-key="color_off"]').forEach(inp => {
      this._bindEntityOverride(inp, (entity, val) => {
        if (!this._config.color_overrides) this._config.color_overrides = {};
        const existing = this._config.color_overrides[entity];
        const cur = (existing && typeof existing === 'object') ? existing : {};
        if (val) { cur.state_off = val; } else { delete cur.state_off; }
        if (cur.state_on || cur.state_off) { this._config.color_overrides[entity] = cur; }
        else { delete this._config.color_overrides[entity]; }
        const preview = root.querySelector(`.color-preview[data-entity="${entity}"][data-state="off"]`);
        if (preview) preview.style.background = val || 'transparent';
      });
    });

    // Per-entity icon-only switch
    requestAnimationFrame(() => {
      root.querySelectorAll('.entity-overrides ha-switch[data-key="iconOnly"]').forEach(sw => {
        sw.addEventListener('change', () => {
          const entity = sw.dataset.entity;
          if (!this._config.icon_only_overrides) this._config.icon_only_overrides = {};
          if (sw.checked) { this._config.icon_only_overrides[entity] = true; }
          else { delete this._config.icon_only_overrides[entity]; }
          this._fireConfigChanged();
        });
      });
    });

    // Per-entity icon rotation override
    root.querySelectorAll('.entity-overrides input[data-key="icon_rotation"]').forEach(inp => {
      this._bindEntityOverride(inp, (entity, val) => {
        if (!this._config.icon_rotation_overrides) this._config.icon_rotation_overrides = {};
        const num = parseInt(val, 10);
        if (Number.isFinite(num)) { this._config.icon_rotation_overrides[entity] = num; }
        else { delete this._config.icon_rotation_overrides[entity]; }
      });
    });

    // Per-entity icon mirror override
    root.querySelectorAll('.entity-overrides select[data-key="icon_mirror"]').forEach(sel => {
      sel.addEventListener('change', () => {
        const entity = sel.dataset.entity;
        if (!this._config.icon_mirror_overrides) this._config.icon_mirror_overrides = {};
        if (sel.value && sel.value !== '') {
          this._config.icon_mirror_overrides[entity] = sel.value;
        } else {
          delete this._config.icon_mirror_overrides[entity];
        }
        this._fireConfigChanged();
      });
    });

    // --- General inputs ---
    this._bindTextInput('cfgTitle', (val) => { this._config.title = val; });
    this._bindNumberInput('cfgCanvasHeight', (val) => { if (val >= 100 && val <= 2000) this._config.canvas_height = val; });
    this._bindTextInput('cfgAspectRatio', (val) => {
      const trimmed = (val || '').trim();
      if (trimmed) this._config.aspect_ratio = trimmed;
      else delete this._config.aspect_ratio;
    });
    this._bindNumberInput('cfgGridSize', (val) => { if (val >= 5 && val <= 100) this._config.grid_size = val; });
    // Default entity picker
    const defEntityPicker = root.getElementById('cfgDefaultEntity');
    if (defEntityPicker) {
      defEntityPicker.addEventListener('value-changed', (ev) => {
        this._config.default_entity = ev.detail.value || null;
        this._fireConfigChanged();
      });
      defEntityPicker.addEventListener('change', () => {
        this._config.default_entity = defEntityPicker.value || null;
        this._fireConfigChanged();
      });
    }

    const labelModeEl = root.getElementById('cfgLabelMode');
    if (labelModeEl) {
      labelModeEl.addEventListener('change', () => {
        this._config.label_mode = labelModeEl.value;
        this._fireConfigChanged();
      });
    }

    // Background image event listener is attached in _initBgUpload()

    // --- Background image settings ---
    const bgSettingChanged = () => {
      // Convert string to object if needed
      if (typeof this._config.background_image === 'string') {
        this._config.background_image = { url: this._config.background_image };
      }
      if (!this._config.background_image) {
        this._config.background_image = {};
      }
      const bg = this._config.background_image;
      const bgSizeEl = root.getElementById('cfgBgSize');
      const bgPosEl = root.getElementById('cfgBgPosition');
      const bgRepeatEl = root.getElementById('cfgBgRepeat');
      const bgBlendEl = root.getElementById('cfgBgBlendMode');
      const bgOpacityEl = root.getElementById('cfgBgOpacity');
      if (bgSizeEl) { if (bgSizeEl.value) bg.size = bgSizeEl.value; else delete bg.size; }
      if (bgPosEl) { if (bgPosEl.value) bg.position = bgPosEl.value; else delete bg.position; }
      if (bgRepeatEl) { if (bgRepeatEl.value) bg.repeat = bgRepeatEl.value; else delete bg.repeat; }
      if (bgBlendEl) { if (bgBlendEl.value) bg.blend_mode = bgBlendEl.value; else delete bg.blend_mode; }
      if (bgOpacityEl) {
        const pct = parseInt(bgOpacityEl.value, 10);
        if (Number.isFinite(pct) && pct < 100) bg.opacity = parseFloat((pct / 100).toFixed(2));
        else delete bg.opacity;
      }
      // If empty object (no url, no settings), set to null
      if (Object.keys(bg).length === 0) {
        this._config.background_image = null;
      }
      this._fireConfigChanged();
    };
    ['cfgBgSize', 'cfgBgPosition', 'cfgBgRepeat', 'cfgBgBlendMode'].forEach(id => {
      const el = root.getElementById(id);
      if (el) el.addEventListener('change', bgSettingChanged);
    });
    const bgOpacitySlider = root.getElementById('cfgBgOpacity');
    const bgOpacityValLabel = root.getElementById('cfgBgOpacityValue');
    if (bgOpacitySlider) {
      bgOpacitySlider.addEventListener('input', () => {
        if (bgOpacityValLabel) bgOpacityValLabel.textContent = `${bgOpacitySlider.value}%`;
      });
      bgOpacitySlider.addEventListener('change', bgSettingChanged);
    }

    // --- Display/Layout/Interaction toggles ---
    this._bindSwitch('cfgMinimalUI', 'minimal_ui');
    this._bindSwitch('cfgShowIcons', 'show_entity_icons');
    root.getElementById('cfgIconStyle')?.addEventListener('change',e=>{this._config.icon_style=e.target.value;this._fireConfigChanged();});
    this._bindSwitch('cfgIconOnly', 'icon_only_mode');
    this._bindSwitch('cfgLiveColors', 'show_live_colors');
    this._bindSwitch('cfgMatchingScenes', 'show_matching_scenes');
    this._bindSwitch('cfgShuffleColors', 'shuffle_colors');
    this._bindSwitch('cfgAlwaysControls', 'always_show_controls');
    this._bindSwitch('cfgShowPowerButton', 'show_power_button');
    this._bindSwitch('cfgControlsBelow', 'controls_below');
    this._bindSwitch('cfgFloatingDraggable','floating_controls_draggable');
    this._bindSwitch('cfgFloatingHideSelection','floating_controls_hide_during_selection');
    const mobileLayout = root.getElementById('cfgMobileControlsLayout');
    if (mobileLayout) mobileLayout.addEventListener('change', () => {
      if (mobileLayout.value === 'centered') this._config.mobile_controls_layout = 'centered';
      else delete this._config.mobile_controls_layout;
      this._fireConfigChanged();
    });
    this._bindSwitch('cfgSwitchTap', 'switch_single_tap');
    this._bindSwitch('cfgUndo', 'undo');
    this._bindSwitch('cfgUndoExternal', 'undo_external');
    this._bindSwitch('cfgGroupMembers', 'highlight_group_members');
    this._bindSwitch('cfgGroupDiamond', 'group_diamond');
    this._bindSwitch('cfgLightTap', 'light_single_tap');
    this._bindSwitch('cfgCanvasTouchScroll', 'canvas_touch_scroll');
    this._bindSwitch('cfgRoomTap','tap_room_to_select');
    this._bindSwitch('cfgAutoRooms','auto_room_detection');
    this._bindSwitch('cfgFloatingAutoPlace','floating_controls_auto_place');
    this._bindSwitch('cfgFloatingCompact','floating_controls_compact');
    this._bindSwitch('cfgAlwaysScenes','always_show_scenes');
    root.getElementById('cfgBgAutoAspect')?.addEventListener('change',e=>{
      const old=this._config.background_image;
      this._config.background_image=typeof old==='string'?{url:old}:{...(old||{})};
      if(e.target.checked)this._config.background_image.auto_aspect=true;else delete this._config.background_image.auto_aspect;
      this._fireConfigChanged();
    });
    this._bindSwitch('cfgMultiSelect','show_multi_select');
    this._bindSwitch('cfgRelativeBrightness','relative_brightness');
    this._bindSwitch('cfgSaveScene','show_save_scene');
    root.getElementById('addSelectionScript')?.addEventListener('click',()=>{
      const id=root.getElementById('newSelectionScript')?.value.trim();
      if(!/^script\.[a-z0-9_]+$/.test(id||''))return;
      this._config.script_buttons=[...(this._config.script_buttons||[]),{script:id}];this._fireConfigChanged();this._render();
    });
    root.querySelectorAll('[data-remove-script]').forEach(b=>b.onclick=()=>{this._config.script_buttons.splice(Number(b.dataset.removeScript),1);this._fireConfigChanged();this._render();});
    root.querySelectorAll('[data-script-label]').forEach(el=>el.onchange=()=>{
      const i=Number(el.dataset.scriptLabel),p=this._config.script_buttons[i];
      this._config.script_buttons[i]={...(typeof p==='string'?{script:p}:p),name:el.value.trim()};this._fireConfigChanged();
    });
    root.querySelectorAll('[data-script-data]').forEach(el=>el.onchange=()=>{
      const i=Number(el.dataset.scriptData),raw=el.value.trim(),p=this._config.script_buttons[i];
      try{const data=raw?JSON.parse(raw):{};if(!data||typeof data!=='object'||Array.isArray(data))throw Error('Enter a JSON object.');el.setCustomValidity('');const next={...(typeof p==='string'?{script:p}:p)};if(Object.keys(data).length)next.data=data;else delete next.data;this._config.script_buttons[i]=next;this._fireConfigChanged();}
      catch(err){el.setCustomValidity(String(err.message||err));el.reportValidity();}
    });
    this._bindSwitch('cfgDynamicDoors','dynamic_doors');
    this._bindSwitch('cfgSharedAdaptive','shared_field_adaptive');
    this._bindSwitch('cfgSharedCrossfade','shared_field_crossfade');
    root.getElementById('cfgSharedBackend')?.addEventListener('change',e=>{
      if(e.target.value==='cpu')delete this._config.shared_field_backend;else this._config.shared_field_backend=e.target.value;
      this._fireConfigChanged();
    });
    root.getElementById('cfgSharedResolution')?.addEventListener('change',e=>{
      const n=Number(e.target.value);if(!Number.isFinite(n))return;
      this._config.shared_field_resolution=Math.max(96,Math.min(640,Math.round(n)));this._fireConfigChanged();
    });
    root.getElementById('cfgGlowRenderer')?.addEventListener('change',e=>{
      if(e.target.value==='shared')this._config.glow_renderer='shared';else delete this._config.glow_renderer;
      this._fireConfigChanged();
    });
    root.getElementById('cfgSelectionShape')?.addEventListener('change',e=>{
      if(['lasso','hold_lasso'].includes(e.target.value))this._config.selection_shape=e.target.value;
      else delete this._config.selection_shape;
      this._fireConfigChanged();
    });

    // --- Appearance (theme) ---
    const themeModeEl = root.getElementById('cfgThemeMode');
    if (themeModeEl) {
      themeModeEl.addEventListener('change', () => {
        if (themeModeEl.value === 'auto') delete this._config.theme_mode;
        else this._config.theme_mode = themeModeEl.value;
        this._fireConfigChanged();
      });
    }
    const themeGlassEl = root.getElementById('cfgThemeGlass');
    if (themeGlassEl) {
      themeGlassEl.addEventListener('change', () => this._setThemeKey('glass', themeGlassEl.checked));
    }
    this._bindNumberInput('cfgThemeGlassBlur', (val) => {
      if (val == null) this._setThemeKey('glass_blur', null);
      else if (val >= 0 && val <= 60) this._setThemeKey('glass_blur', val);
    });
    root.getElementById('cfgThemeRadius')?.addEventListener('change',e=>this._setThemeKey('border_radius',e.target.value.trim()));
    this._bindThemeColor('cfgThemeAccent', 'cfgThemeAccentPicker', 'accent_color');
    this._bindThemeColor('cfgThemeCardBg', 'cfgThemeCardBgPicker', 'card_background');
    this._bindThemeColor('cfgThemeCanvasBg', 'cfgThemeCanvasBgPicker', 'canvas_background');
    this._bindThemeColor('cfgThemeControlsBg', 'cfgThemeControlsBgPicker', 'controls_background');
    this._bindThemeColor('cfgThemeSliderTrack', 'cfgThemeSliderTrackPicker', 'slider_track');
    this._bindThemeColor('cfgThemeText', 'cfgThemeTextPicker', 'text_color');
    this._bindThemeColor('cfgThemeText2', 'cfgThemeText2Picker', 'secondary_text_color');
    this._bindThemeColor('cfgThemeBorder', 'cfgThemeBorderPicker', 'border_color');
    this._bindThemeColor('cfgThemeGrid', 'cfgThemeGridPicker', 'grid_color');
    this._bindThemeColor('cfgThemeLabelBg', 'cfgThemeLabelBgPicker', 'label_background');
    this._bindThemeColor('cfgThemeLabelText', 'cfgThemeLabelTextPicker', 'label_text');

    // Light size slider
    const lsSlider = root.getElementById('cfgLightSize');
    const lsVal = root.getElementById('cfgLightSizeValue');
    if (lsSlider) {
      lsSlider.addEventListener('input', () => { if (lsVal) lsVal.textContent = `${lsSlider.value}px`; });
      lsSlider.addEventListener('change', () => {
        const v = parseInt(lsSlider.value, 10);
        if (Number.isFinite(v) && v > 0) { this._config.light_size = v; this._fireConfigChanged(); }
      });
    }

    // Icon rotation slider
    const irSlider = root.getElementById('cfgIconRotation');
    const irVal = root.getElementById('cfgIconRotationValue');
    if (irSlider) {
      irSlider.addEventListener('input', () => { if (irVal) irVal.textContent = `${irSlider.value}°`; });
      irSlider.addEventListener('change', () => {
        const v = parseInt(irSlider.value, 10);
        if (Number.isFinite(v)) { this._config.icon_rotation = v; this._fireConfigChanged(); }
      });
    }

    // Icon mirror select
    const mirrorEl = root.getElementById('cfgIconMirror');
    if (mirrorEl) {
      mirrorEl.addEventListener('change', () => {
        this._config.icon_mirror = mirrorEl.value === 'none' ? 'none' : mirrorEl.value;
        this._fireConfigChanged();
      });
    }

    // --- Effect filter dropdowns ---
    const efDefault = root.getElementById('cfgEffectFilterDefault');
    if (efDefault) {
      efDefault.addEventListener('change', () => {
        this._config.effect_filter_default = efDefault.value;
        this._fireConfigChanged();
      });
    }
    const efSelected = root.getElementById('cfgEffectFilterSelected');
    if (efSelected) {
      efSelected.addEventListener('change', () => {
        this._config.effect_filter_selected = efSelected.value;
        this._fireConfigChanged();
      });
    }

    // --- Adaptive Lighting ---
    const updateAdaptive = (mutator) => {
      const raw = this._config.adaptive_lighting;
      const obj = (raw && typeof raw === 'object') ? { ...raw } : (raw === true ? { enabled: true } : {});
      mutator(obj);
      // Keep saved YAML minimal: drop editor-managed keys at their defaults;
      // advanced keys set by hand (transition, adapt_color, ...) survive.
      if (obj.enabled !== true) delete obj.enabled;
      if (!obj.switch) delete obj.switch;
      if (!obj.turn_on_lights) delete obj.turn_on_lights;
      if (Object.keys(obj).length === 0) delete this._config.adaptive_lighting;
      else this._config.adaptive_lighting = obj;
      this._fireConfigChanged();
    };
    const alEnabled = root.getElementById('cfgAdaptiveEnabled');
    if (alEnabled) {
      alEnabled.addEventListener('change', () => {
        updateAdaptive(obj => { obj.enabled = !!alEnabled.checked; });
      });
    }
    const alSwitchInput = root.getElementById('cfgAdaptiveSwitch');
    if (alSwitchInput) {
      alSwitchInput.addEventListener('change', () => {
        updateAdaptive(obj => { obj.switch = alSwitchInput.value.trim(); });
      });
    }
    const alTurnOn = root.getElementById('cfgAdaptiveTurnOn');
    if (alTurnOn) {
      alTurnOn.addEventListener('change', () => {
        updateAdaptive(obj => { obj.turn_on_lights = !!alTurnOn.checked; });
      });
    }

    for(const [id,key] of [['cfgAdaptiveBrightness','adapt_brightness'],['cfgAdaptiveColor','adapt_color'],['cfgAdaptiveRGB','prefer_rgb_color'],['cfgAdaptiveClear','clear_manual_control']]){
      root.getElementById(id)?.addEventListener('change',e=>updateAdaptive(obj=>{obj[key]=e.target.checked;}));
    }
    for(const [id,key] of [['cfgAdaptiveName','name'],['cfgAdaptiveIcon','icon'],['cfgAdaptiveTransition','transition']]){
      root.getElementById(id)?.addEventListener('change',e=>{
        const v=e.target.value.trim();
        if(key==='transition'&&v&&(!Number.isFinite(Number(v))||Number(v)<0))return;
        updateAdaptive(obj=>{if(!v)delete obj[key];else obj[key]=key==='transition'?Number(v):v;});
      });
    }

    // --- Color inputs (synced picker + text) ---
    this._bindColorPair('cfgSwitchOnColor', 'cfgSwitchOnColorPicker', 'switch_on_color', '#ffa500');
    this._bindColorPair('cfgSwitchOffColor', 'cfgSwitchOffColorPicker', 'switch_off_color', '#3a3a3a');
    this._bindColorPair('cfgSceneColor', 'cfgSceneColorPicker', 'scene_color', '#6366f1');
    this._bindColorPair('cfgBinarySensorOnColor', 'cfgBinarySensorOnColorPicker', 'binary_sensor_on_color', '#4caf50');
    this._bindColorPair('cfgBinarySensorOffColor', 'cfgBinarySensorOffColorPicker', 'binary_sensor_off_color', '#2a2a2a');

    // --- Color presets ---
    root.querySelectorAll('.color-preset-chip .remove-preset').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = parseInt(btn.dataset.index, 10);
        if (!Array.isArray(this._config.color_presets)) return;
        this._config.color_presets.splice(idx, 1);
        this._fireConfigChanged();
        this._render();
      });
    });

    const addPresetBtn = root.getElementById('addPresetBtn');
    const presetPicker = root.getElementById('presetColorPicker');
    if (addPresetBtn && presetPicker) {
      addPresetBtn.addEventListener('click', () => presetPicker.click());
      presetPicker.addEventListener('input', (e) => {
        const color = e.target.value;
        if (!Array.isArray(this._config.color_presets)) this._config.color_presets = [];
        this._config.color_presets.push(color);
        this._fireConfigChanged();
        this._render();
      });
    }

    // --- Effect presets ---
    root.querySelectorAll('.effect-preset-row .remove-effect-preset').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = parseInt(btn.dataset.index, 10);
        if (!Array.isArray(this._config.effect_presets)) return;
        this._config.effect_presets.splice(idx, 1);
        this._fireConfigChanged();
        this._render();
      });
    });
    root.querySelectorAll('.effect-preset-row .effect-name-input').forEach(input => {
      input.addEventListener('change', () => {
        const idx = parseInt(input.dataset.index, 10);
        if (!Array.isArray(this._config.effect_presets) || !this._config.effect_presets[idx]) return;
        this._config.effect_presets[idx].effect = input.value.trim();
        this._fireConfigChanged();
      });
    });
    root.querySelectorAll('.effect-preset-row .effect-icon-input').forEach(input => {
      input.addEventListener('change', () => {
        const idx = parseInt(input.dataset.index, 10);
        if (!Array.isArray(this._config.effect_presets) || !this._config.effect_presets[idx]) return;
        this._config.effect_presets[idx].icon = input.value.trim() || 'mdi:auto-fix';
        this._fireConfigChanged();
      });
    });
    root.querySelectorAll('.effect-filter-default').forEach(sel => {
      sel.addEventListener('change', () => {
        const idx = parseInt(sel.dataset.index, 10);
        if (!Array.isArray(this._config.effect_presets) || !this._config.effect_presets[idx]) return;
        this._config.effect_presets[idx].filter_default = sel.value || '';
        this._fireConfigChanged();
      });
    });
    root.querySelectorAll('.effect-filter-selected').forEach(sel => {
      sel.addEventListener('change', () => {
        const idx = parseInt(sel.dataset.index, 10);
        if (!Array.isArray(this._config.effect_presets) || !this._config.effect_presets[idx]) return;
        this._config.effect_presets[idx].filter_selected = sel.value || '';
        this._fireConfigChanged();
      });
    });
    root.querySelectorAll('.effect-light-cb').forEach(cb => {
      cb.addEventListener('change', () => {
        const idx = parseInt(cb.dataset.index, 10);
        if (!Array.isArray(this._config.effect_presets) || !this._config.effect_presets[idx]) return;
        const preset = this._config.effect_presets[idx];
        if (!Array.isArray(preset.lights)) preset.lights = [];
        const entityId = cb.dataset.entity;
        if (cb.checked) {
          if (!preset.lights.includes(entityId)) preset.lights.push(entityId);
        } else {
          preset.lights = preset.lights.filter(l => l !== entityId);
        }
        // Update the "(all)" hint
        const hintEl = cb.closest('.effect-lights-row')?.querySelector('.effect-lights-hint');
        if (hintEl) hintEl.textContent = preset.lights.length === 0 ? '(all)' : '';
        this._fireConfigChanged();
      });
    });
    const addEffectPresetBtn = root.getElementById('addEffectPresetBtn');
    if (addEffectPresetBtn) {
      addEffectPresetBtn.addEventListener('click', () => {
        if (!Array.isArray(this._config.effect_presets)) this._config.effect_presets = [];
        this._config.effect_presets.push({ effect: '', icon: 'mdi:auto-fix', lights: [], filter_default: '', filter_selected: '' });
        this._fireConfigChanged();
        this._render();
      });
    }

    // --- Canvas Elements ---
    // Add canvas element buttons
    root.querySelectorAll('.add-ce-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const type = btn.dataset.ceType;
        if (!type) return;
        if (!Array.isArray(this._config.canvas_elements)) this._config.canvas_elements = [];
        const newId = this._generateCanvasElementId();
        const newEl = { type, position: { x: 50, y: 50 }, id: newId, show_background: true };
        if (type === 'link') { newEl.icon = 'mdi:link'; }
        if (type === 'sensor') { newEl.entity = ''; newEl.show_icon = true; }
        if (type === 'template') { newEl.content = ''; }
        this._config.canvas_elements.push(newEl);
        this._expandedCanvasElement = newEl.id;
        this._fireConfigChanged();
        this._render();
      });
    });

    // Canvas element expand/collapse
    root.querySelectorAll('.ce-main').forEach(main => {
      main.addEventListener('click', (e) => {
        if (e.target.closest('.entity-btn')) return;
        const item = main.closest('.ce-item');
        const ceId = item.dataset.ceId;
        this._expandedCanvasElement = (this._expandedCanvasElement === ceId) ? null : ceId;
        root.querySelectorAll('.ce-item').forEach(it => {
          it.classList.toggle('expanded', it.dataset.ceId === this._expandedCanvasElement);
        });
      });
    });
    root.querySelectorAll('.ce-item .entity-btn.expand').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const item = btn.closest('.ce-item');
        const ceId = item.dataset.ceId;
        this._expandedCanvasElement = (this._expandedCanvasElement === ceId) ? null : ceId;
        root.querySelectorAll('.ce-item').forEach(it => {
          it.classList.toggle('expanded', it.dataset.ceId === this._expandedCanvasElement);
        });
      });
    });

    // Canvas element remove
    root.querySelectorAll('.ce-item .entity-btn.remove').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = parseInt(btn.dataset.ceIndex, 10);
        if (!Array.isArray(this._config.canvas_elements)) return;
        const removed = this._config.canvas_elements[idx];
        this._config.canvas_elements.splice(idx, 1);
        if (removed && this._expandedCanvasElement === removed.id) this._expandedCanvasElement = null;
        this._fireConfigChanged();
        this._render();
      });
    });

    // Canvas element field editing
    root.querySelectorAll('.ce-settings input, .ce-settings select').forEach(inp => {
      const ceIndex = parseInt(inp.dataset.ceIndex, 10);
      const key = inp.dataset.ceKey;
      if (isNaN(ceIndex) || !key) return;

      let timer = null;
      const apply = () => {
        clearTimeout(timer);
        if (!Array.isArray(this._config.canvas_elements) || !this._config.canvas_elements[ceIndex]) return;
        const el = this._config.canvas_elements[ceIndex];
        const val = inp.value;

        // Handle nested keys like "style.color" or "tap_action.action"
        const parts = key.split('.');
        if (parts.length === 1) {
          // Simple field
          if (key === 'size') {
            const num = parseInt(val, 10);
            el[key] = Number.isFinite(num) && num > 0 ? num : 40;
          } else if (key === 'show_icon') {
            el[key] = inp.checked;
          } else {
            el[key] = val;
          }
        } else if (parts[0] === 'position') {
          const n=Number(val);if(!val.trim()||!Number.isFinite(n)||n<0||n>100)return;
          el.position={x:50,y:50,...el.position,[parts[1]]:n};
        } else if (parts[0] === 'style') {
          if (!el.style) el.style = {};
          const styleProp = parts[1];
          if (val === '' || val === undefined) {
            delete el.style[styleProp];
          } else if (styleProp === 'font_size') {
            const n = parseFloat(val);
            if (Number.isFinite(n)) el.style[styleProp] = n;
            else delete el.style[styleProp];
          } else if (styleProp === 'opacity') {
            const n = parseFloat(val);
            if (Number.isFinite(n)) el.style[styleProp] = Math.max(0, Math.min(1, n));
            else delete el.style[styleProp];
          } else {
            el.style[styleProp] = val;
          }
        } else if (parts[0] === 'tap_action' || parts[0] === 'hold_action' || parts[0] === 'double_tap_action') {
          const actionKey = parts[0];
          if (!el[actionKey]) el[actionKey] = { action: 'none' };
          if (parts[1] === 'action') {
            el[actionKey] = { action: val };
            // Re-render to show/hide action-specific fields
            this._fireConfigChanged();
            this._render();
            return;
          } else {
            el[actionKey][parts[1]] = val;
          }
        }
        this._fireConfigChanged();
      };

      if (inp.tagName === 'SELECT') {
        inp.addEventListener('change', apply);
      } else {
        inp.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(apply, 400); });
        inp.addEventListener('change', apply);
      }
    });

    root.querySelectorAll('[data-ce-json]').forEach(el=>el.onchange=()=>{
      const item=this._config.canvas_elements?.[Number(el.dataset.ceIndex)],key=el.dataset.ceJson;
      if(!item?.[key])return;
      try{
        const raw=el.value.trim(),v=raw?JSON.parse(raw):{};
        if(!v||typeof v!=='object'||Array.isArray(v))throw Error('Enter a JSON object.');
        el.setCustomValidity('');delete item[key].data;
        if(Object.keys(v).length)item[key].service_data=v;else delete item[key].service_data;
        this._fireConfigChanged();
      }catch(err){el.setCustomValidity(String(err.message||err));el.reportValidity();}
    });

    // Canvas element entity pickers (ha-entity-picker)
    requestAnimationFrame(() => {
      root.querySelectorAll('.ce-entity-picker').forEach(picker => {
        const ceIndex = parseInt(picker.dataset.ceIndex, 10);
        const key = picker.dataset.ceKey;
        if (isNaN(ceIndex) || !key) return;
        const el = this._config.canvas_elements?.[ceIndex];
        if (!el) return;
        // Set initial value
        const parts = key.split('.');
        if (parts.length === 1) {
          picker.value = el[key] || '';
        } else {
          picker.value = el[parts[0]]?.[parts[1]] || el.entity || '';
        }
        if (this._hass) picker.hass = this._hass;
        // Listen for value changes
        picker.addEventListener('value-changed', (e) => {
          const val = e.detail?.value || '';
          if (!Array.isArray(this._config.canvas_elements) || !this._config.canvas_elements[ceIndex]) return;
          const el = this._config.canvas_elements[ceIndex];
          const parts = key.split('.');
          if (parts.length === 1) {
            el[key] = val;
          } else {
            const actionKey = parts[0];
            if (!el[actionKey]) el[actionKey] = { action: 'none' };
            el[actionKey][parts[1]] = val;
          }
          this._fireConfigChanged();
        });
      });
    });

    // Canvas element background toggle
    requestAnimationFrame(() => {
      root.querySelectorAll('.ce-bg-switch').forEach(sw => {
        const ceIndex = parseInt(sw.dataset.ceIndex, 10);
        if (isNaN(ceIndex)) return;
        sw.addEventListener('change', () => {
          if (!Array.isArray(this._config.canvas_elements) || !this._config.canvas_elements[ceIndex]) return;
          this._config.canvas_elements[ceIndex].show_background = sw.checked;
          this._fireConfigChanged();
        });
      });
    });

    // Canvas element show_icon toggle (sensor type)
    requestAnimationFrame(() => {
      root.querySelectorAll('.ce-show-icon-switch').forEach(sw => {
        const ceIndex = parseInt(sw.dataset.ceIndex, 10);
        if (isNaN(ceIndex)) return;
        sw.addEventListener('change', () => {
          if (!Array.isArray(this._config.canvas_elements) || !this._config.canvas_elements[ceIndex]) return;
          this._config.canvas_elements[ceIndex].show_icon = sw.checked;
          this._fireConfigChanged();
        });
      });
    });

    // --- Temperature inputs ---
    const editTemp=(key,val)=>{
      const c=this._config,r=c.temperature_range;
      if(r){
        if(c.temperature_min==null)c.temperature_min=Array.isArray(r)?r[0]:r.min;
        if(c.temperature_max==null)c.temperature_max=Array.isArray(r)?r[1]:r.max;
        delete c.temperature_range;
      }
      if(val==null)delete c[key];
      else if(val>=1000&&val<=10000)c[key]=val;
    };
    this._bindNumberInput('cfgTempMin',val=>editTemp('temperature_min',val));
    this._bindNumberInput('cfgTempMax',val=>editTemp('temperature_max',val));

    // --- Glow settings ---
    const ensureGlow = () => {
      if (!this._config.glow || typeof this._config.glow !== 'object') this._config.glow = {};
    };
    const glowEnabledEl = root.getElementById('cfgGlowEnabled');
    if (glowEnabledEl) {
      glowEnabledEl.addEventListener('change', () => {
        ensureGlow();
        this._config.glow.enabled = glowEnabledEl.checked;
        this._fireConfigChanged();
      });
    }
    const glowScaleEl = root.getElementById('cfgGlowScaleBrightness');
    if (glowScaleEl) {
      glowScaleEl.addEventListener('change', () => {
        ensureGlow();
        this._config.glow.scale_with_brightness = glowScaleEl.checked;
        this._fireConfigChanged();
      });
    }

    const glowShapeEl = root.getElementById('cfgGlowShape');
    if (glowShapeEl) {
      glowShapeEl.addEventListener('change', () => {
        ensureGlow();
        this._config.glow.shape = glowShapeEl.value;
        // Show/hide custom shape textarea
        const csRow = root.getElementById('cfgGlowCustomShapeRow');
        if (csRow) csRow.style.display = glowShapeEl.value === 'custom' ? 'flex' : 'none';
        this._fireConfigChanged();
      });
    }
    const glowCustomShapeEl = root.getElementById('cfgGlowCustomShape');
    if (glowCustomShapeEl) {
      let csTimer = null;
      const parseCustomShape = () => {
        ensureGlow();
        const parsed = this._parseCustomShapeText(glowCustomShapeEl.value);
        if (parsed) { this._config.glow.custom_shape = parsed; }
        else { delete this._config.glow.custom_shape; }
        this._fireConfigChanged();
      };
      glowCustomShapeEl.addEventListener('input', () => {
        clearTimeout(csTimer);
        csTimer = setTimeout(parseCustomShape, 500);
      });
      glowCustomShapeEl.addEventListener('change', () => {
        clearTimeout(csTimer);
        parseCustomShape();
      });
    }
    const glowFalloffEl = root.getElementById('cfgGlowFalloff');
    if (glowFalloffEl) {
      glowFalloffEl.addEventListener('change', () => {
        ensureGlow();
        this._config.glow.falloff = glowFalloffEl.value;
        this._fireConfigChanged();
      });
    }

    root.getElementById('cfgGlowGradient')?.addEventListener('change',e=>{
      const el=e.target,raw=el.value.trim();
      try{const pairs=raw?this._parsePairs(raw,2,0,100,0,1):null;el.setCustomValidity('');ensureGlow();if(pairs)this._config.glow.gradient_stops=pairs;else delete this._config.glow.gradient_stops;this._fireConfigChanged();}
      catch(err){el.setCustomValidity(err.message);el.reportValidity();}
    });
    // Glow number inputs
    const glowNumFields = [
      ['cfgGlowDirection', 'direction'],
      ['cfgGlowSpread', 'spread'],
      ['cfgGlowLength', 'length'],
      ['cfgGlowWidth', 'width'],
      ['cfgGlowBlur', 'blur'],
      ['cfgGlowOffsetX', 'offset_x'],
      ['cfgGlowOffsetY', 'offset_y'],
    ];
    glowNumFields.forEach(([id, key]) => {
      const el = root.getElementById(id);
      if (!el) return;
      el.addEventListener('change', () => {
        ensureGlow();
        const raw = el.value.trim();
        if (raw === '') { delete this._config.glow[key]; }
        else {
          const v=['length','width'].includes(key)?SpatialLightColorCard.normalizeGlowSize(raw,null):parseFloat(raw);
          if(v!==null&&(typeof v==='string'||Number.isFinite(v)))this._config.glow[key]=v;
        }
        this._fireConfigChanged();
      });
    });

    // Glow intensity slider (0-100 → 0-1)
    const glowIntSlider = root.getElementById('cfgGlowIntensity');
    const glowIntLabel = root.getElementById('cfgGlowIntensityValue');
    if (glowIntSlider) {
      glowIntSlider.addEventListener('input', () => {
        if (glowIntLabel) glowIntLabel.textContent = `${glowIntSlider.value}%`;
      });
      glowIntSlider.addEventListener('change', () => {
        ensureGlow();
        this._config.glow.intensity = parseFloat((parseInt(glowIntSlider.value, 10) / 100).toFixed(2));
        this._fireConfigChanged();
      });
    }
    // Glow edge softness slider (0-100 → 0-1)
    const glowEdgeSlider = root.getElementById('cfgGlowEdgeSoftness');
    const glowEdgeLabel = root.getElementById('cfgGlowEdgeSoftnessValue');
    if (glowEdgeSlider) {
      glowEdgeSlider.addEventListener('input', () => {
        if (glowEdgeLabel) glowEdgeLabel.textContent = `${glowEdgeSlider.value}%`;
      });
      glowEdgeSlider.addEventListener('change', () => {
        ensureGlow();
        this._config.glow.edge_softness = parseFloat((parseInt(glowEdgeSlider.value, 10) / 100).toFixed(2));
        this._fireConfigChanged();
      });
    }
    // Glow start width slider (0-100 → 0-1)
    const glowStartSlider = root.getElementById('cfgGlowStartWidth');
    const glowStartLabel = root.getElementById('cfgGlowStartWidthValue');
    if (glowStartSlider) {
      glowStartSlider.addEventListener('input', () => {
        if (glowStartLabel) glowStartLabel.textContent = `${glowStartSlider.value}%`;
      });
      glowStartSlider.addEventListener('change', () => {
        ensureGlow();
        this._config.glow.start_width = parseFloat((parseInt(glowStartSlider.value, 10) / 100).toFixed(2));
        this._fireConfigChanged();
      });
    }

    // Glow color (text + picker pair)
    const glowColorText = root.getElementById('cfgGlowColor');
    const glowColorPicker = root.getElementById('cfgGlowColorPicker');
    if (glowColorText && glowColorPicker) {
      let glowColorTimer = null;
      glowColorText.addEventListener('input', () => {
        clearTimeout(glowColorTimer);
        glowColorTimer = setTimeout(() => {
          ensureGlow();
          const val = glowColorText.value.trim();
          if (val) {
            this._config.glow.color = val;
            if (/^#[0-9a-fA-F]{6}$/.test(val)) glowColorPicker.value = val;
          } else {
            delete this._config.glow.color;
          }
          this._fireConfigChanged();
        }, 400);
      });
      glowColorText.addEventListener('change', () => {
        clearTimeout(glowColorTimer);
        ensureGlow();
        const val = glowColorText.value.trim();
        if (val) {
          this._config.glow.color = val;
          if (/^#[0-9a-fA-F]{6}$/.test(val)) glowColorPicker.value = val;
        } else {
          delete this._config.glow.color;
        }
        this._fireConfigChanged();
      });
      glowColorPicker.addEventListener('input', () => {
        glowColorText.value = glowColorPicker.value;
        ensureGlow();
        this._config.glow.color = glowColorPicker.value;
        this._fireConfigChanged();
      });
    }

    // --- Glow Walls ---
    // Add wall buttons
    const addWallLineBtn = root.getElementById('addWallLineBtn');
    if (addWallLineBtn) {
      addWallLineBtn.addEventListener('click', () => {
        if (!Array.isArray(this._config.glow_walls)) this._config.glow_walls = [];
        this._config.glow_walls.push({ x1: 20, y1: 50, x2: 80, y2: 50 });
        this._fireConfigChanged();
        this._render();
      });
    }
    const addWallBoxBtn = root.getElementById('addWallBoxBtn');
    if (addWallBoxBtn) {
      addWallBoxBtn.addEventListener('click', () => {
        if (!Array.isArray(this._config.glow_walls)) this._config.glow_walls = [];
        this._config.glow_walls.push({ x: 20, y: 20, width: 60, height: 60 });
        this._fireConfigChanged();
        this._render();
      });
    }
    // Wall remove buttons
    root.querySelectorAll('.wall-item .entity-btn.remove').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = parseInt(btn.dataset.wallIndex, 10);
        if (!Array.isArray(this._config.glow_walls)) return;
        this._config.glow_walls.splice(idx, 1);
        this._fireConfigChanged();
        this._render();
      });
    });
    // Wall field editing
    root.querySelectorAll('.wall-fields input').forEach(inp => {
      const idx = parseInt(inp.dataset.wallIndex, 10);
      const key = inp.dataset.wallKey;
      if (isNaN(idx) || !key) return;
      inp.addEventListener('change', () => {
        if (!Array.isArray(this._config.glow_walls) || !this._config.glow_walls[idx]) return;
        let wall = this._config.glow_walls[idx];
        // Convert array to object form if needed
        if (Array.isArray(wall)) {
          wall = { x1: wall[0], y1: wall[1], x2: wall[2], y2: wall[3] };
          this._config.glow_walls[idx] = wall;
        }
        const v = parseFloat(inp.value);
        if (Number.isFinite(v)) wall[key] = v;
        this._fireConfigChanged();
      });
    });

    // --- Custom CSS ---
    const customCssEl = root.getElementById('cfgCustomCss');
    if (customCssEl) {
      let cssTimer = null;
      customCssEl.addEventListener('input', () => {
        clearTimeout(cssTimer);
        cssTimer = setTimeout(() => {
          this._config.custom_css = customCssEl.value;
          this._fireConfigChanged();
        }, 500);
      });
      customCssEl.addEventListener('change', () => {
        clearTimeout(cssTimer);
        this._config.custom_css = customCssEl.value;
        this._fireConfigChanged();
      });
    }

    // --- Per-entity glow overrides ---
    root.querySelectorAll('[data-inherit-key]').forEach(el=>el.onchange=()=>{
      const key=el.dataset.inheritKey,id=el.dataset.entity,obj=this._config[key]||={};
      if(el.value==='')delete obj[id];else obj[id]=el.value==='true';
      if(!Object.keys(obj).length)delete this._config[key];
      this._fireConfigChanged();
    });
    root.querySelectorAll('[data-glow-field]').forEach(el=>el.onchange=()=>{
      const id=el.dataset.entity,key=el.dataset.glowField,raw=el.value.trim();
      const old=this._config.glow_overrides?.[id]||{},next={...old};
      try{
        if(!raw)delete next[key];
        else if(key==='gradient_stops')next[key]=this._parsePairs(raw,2,0,100,0,1);
        else if(['enabled','scale_with_brightness'].includes(key))next[key]=raw==='true';
        else if(['width','length'].includes(key)){
          const value=SpatialLightColorCard.normalizeGlowSize(raw,null);
          if(value===null)throw Error('Enter a positive pixel value or percentage.');next[key]=value;
        }else if(['falloff','color'].includes(key))next[key]=raw;
        else {
          const value=Number(raw);
          if(!Number.isFinite(value)||(['start_width','edge_softness'].includes(key)&&(value<0||value>1))||(key==='blur'&&value<0)||(key==='spread'&&value<=0))throw Error('Enter a valid number.');
          next[key]=value;
        }
        el.setCustomValidity('');
      }catch(err){el.setCustomValidity(err.message);el.reportValidity();return;}
      this._config.glow_overrides||={};
      if(Object.keys(next).length)this._config.glow_overrides[id]=next;else delete this._config.glow_overrides[id];
      if(!Object.keys(this._config.glow_overrides).length)delete this._config.glow_overrides;
      this._fireConfigChanged();
    });
    requestAnimationFrame(() => {
      root.querySelectorAll('.entity-overrides ha-switch[data-key="glowEnabled"]').forEach(sw => {
        sw.addEventListener('change', () => {
          const entity = sw.dataset.entity;
          if (!this._config.glow_overrides) this._config.glow_overrides = {};
          if (!this._config.glow_overrides[entity]) this._config.glow_overrides[entity] = {};
          this._config.glow_overrides[entity].enabled = sw.checked;
          this._fireConfigChanged();
        });
      });
    });
    root.querySelectorAll('.entity-overrides select[data-key="glowShape"]').forEach(sel => {
      sel.addEventListener('change', () => {
        const entity = sel.dataset.entity;
        if (!this._config.glow_overrides) this._config.glow_overrides = {};
        if (!this._config.glow_overrides[entity]) this._config.glow_overrides[entity] = {};
        if (sel.value) { this._config.glow_overrides[entity].shape = sel.value; }
        else { delete this._config.glow_overrides[entity].shape; }
        // Show/hide per-entity custom shape textarea
        const csRow = root.querySelector(`.override-row[data-entity="${entity}"][data-key="glowCustomShapeRow"]`);
        if (csRow) csRow.style.display = sel.value === 'custom' ? 'flex' : 'none';
        this._fireConfigChanged();
      });
    });
    root.querySelectorAll('.entity-overrides textarea[data-key="glowCustomShape"]').forEach(ta => {
      let csTimer = null;
      const parseAndSave = () => {
        const entity = ta.dataset.entity;
        if (!this._config.glow_overrides) this._config.glow_overrides = {};
        if (!this._config.glow_overrides[entity]) this._config.glow_overrides[entity] = {};
        const parsed = this._parseCustomShapeText(ta.value);
        if (parsed) { this._config.glow_overrides[entity].custom_shape = parsed; }
        else { delete this._config.glow_overrides[entity].custom_shape; }
        this._fireConfigChanged();
      };
      ta.addEventListener('input', () => { clearTimeout(csTimer); csTimer = setTimeout(parseAndSave, 500); });
      ta.addEventListener('change', () => { clearTimeout(csTimer); parseAndSave(); });
    });
    root.querySelectorAll('.entity-overrides input[data-key="glowDirection"]').forEach(inp => {
      this._bindEntityOverride(inp, (entity, val) => {
        if (!this._config.glow_overrides) this._config.glow_overrides = {};
        if (!this._config.glow_overrides[entity]) this._config.glow_overrides[entity] = {};
        const num = parseFloat(val);
        if (Number.isFinite(num)) { this._config.glow_overrides[entity].direction = num; }
        else { delete this._config.glow_overrides[entity].direction; }
      });
    });
    root.querySelectorAll('.entity-overrides input[data-key="glowIntensity"]').forEach(inp => {
      this._bindEntityOverride(inp, (entity, val) => {
        if (!this._config.glow_overrides) this._config.glow_overrides = {};
        if (!this._config.glow_overrides[entity]) this._config.glow_overrides[entity] = {};
        const num = parseFloat(val);
        if (Number.isFinite(num)) { this._config.glow_overrides[entity].intensity = Math.max(0, Math.min(1, num)); }
        else { delete this._config.glow_overrides[entity].intensity; }
      });
    });

    // --- Per-entity style overrides ---
    root.querySelectorAll('.entity-overrides input[data-key="styleOverride"]').forEach(inp => {
      this._bindEntityOverride(inp, (entity, val) => {
        if (!this._config.style_overrides) this._config.style_overrides = {};
        if (val) { this._config.style_overrides[entity] = val; }
        else { delete this._config.style_overrides[entity]; }
      });
    });
  }

  /** Set/delete a key under config.theme, pruning the object when empty. */
  _setThemeKey(key, val) {
    if (!this._config.theme || typeof this._config.theme !== 'object') this._config.theme = {};
    if (val === '' || val == null || val === false) {
      delete this._config.theme[key];
    } else {
      this._config.theme[key] = val;
    }
    if (Object.keys(this._config.theme).length === 0) delete this._config.theme;
    this._fireConfigChanged();
  }

  /**
   * Like _bindColorPair, but nested under config.theme and with "empty means
   * inherit from the theme" semantics instead of a hardcoded fallback.
   */
  _bindThemeColor(textId, pickerId, key) {
    const root = this.shadowRoot;
    const textEl = root.getElementById(textId);
    const pickerEl = root.getElementById(pickerId);
    if (!textEl || !pickerEl) return;

    let timer = null;
    const commit = (val) => {
      this._setThemeKey(key, val.trim());
      if (/^#[0-9a-fA-F]{6}$/.test(val.trim())) pickerEl.value = val.trim();
    };
    textEl.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => commit(textEl.value), 400);
    });
    textEl.addEventListener('change', () => {
      clearTimeout(timer);
      commit(textEl.value);
    });
    pickerEl.addEventListener('input', () => {
      textEl.value = pickerEl.value;
      this._setThemeKey(key, pickerEl.value);
    });
  }

  _bindColorPair(textId, pickerId, configKey, fallback) {
    const root = this.shadowRoot;
    const textEl = root.getElementById(textId);
    const pickerEl = root.getElementById(pickerId);
    if (!textEl || !pickerEl) return;

    let timer = null;
    textEl.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const val = textEl.value.trim();
        if (val) {
          this._config[configKey] = val;
          // Try to sync picker (only valid 6-digit hex)
          if (/^#[0-9a-fA-F]{6}$/.test(val)) pickerEl.value = val;
        } else {
          this._config[configKey] = fallback;
          pickerEl.value = fallback;
        }
        this._fireConfigChanged();
      }, 400);
    });
    textEl.addEventListener('change', () => {
      clearTimeout(timer);
      const val = textEl.value.trim() || fallback;
      this._config[configKey] = val;
      if (/^#[0-9a-fA-F]{6}$/.test(val)) pickerEl.value = val;
      this._fireConfigChanged();
    });

    pickerEl.addEventListener('input', () => {
      textEl.value = pickerEl.value;
      this._config[configKey] = pickerEl.value;
      this._fireConfigChanged();
    });
  }

  _bindEntityOverride(inputEl, setter) {
    let timer = null;
    const apply = () => {
      clearTimeout(timer);
      setter(inputEl.dataset.entity, inputEl.value);
      this._fireConfigChanged();
    };
    inputEl.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(apply, 400); });
    inputEl.addEventListener('change', apply);
  }

  _bindTextInput(id, setter) {
    const el = this.shadowRoot.getElementById(id);
    if (!el) return;
    let t = null;
    el.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { setter(el.value); this._fireConfigChanged(); }, 300); });
    el.addEventListener('change', () => { clearTimeout(t); setter(el.value); this._fireConfigChanged(); });
  }

  _bindNumberInput(id, setter) {
    const el = this.shadowRoot.getElementById(id);
    if (!el) return;
    el.addEventListener('change', () => {
      const raw = el.value.trim();
      if (raw === '') { setter(null); this._fireConfigChanged(); return; }
      const v = parseInt(raw, 10);
      if (Number.isFinite(v)) { setter(v); this._fireConfigChanged(); }
    });
  }

  _bindSwitch(id, key) {
    const el = this.shadowRoot.getElementById(id);
    if (!el) return;
    el.addEventListener('change', () => { this._config[key] = el.checked; this._fireConfigChanged(); });
  }
}

// Guard against double-registration if this module is loaded more than once
// (e.g., manual /local/ resource + HACS, or HMR during development).
if (!customElements.get('spatial-light-color-card-editor')) {
  customElements.define('spatial-light-color-card-editor', SpatialLightColorCardEditor);
}
if (!customElements.get('spatial-light-color-card')) {
  customElements.define('spatial-light-color-card', SpatialLightColorCard);
}

window.customCards = window.customCards || [];
if (!window.customCards.some(c => c && c.type === 'spatial-light-color-card')) {
  window.customCards.push({
    type: 'spatial-light-color-card',
    name: 'Spatial Light Color Card',
    description: 'Spatial layout for lights with grouped color, brightness, and temperature controls.',
    preview: true,
    documentationURL: 'https://github.com/Mihonarium/hass-spatial-lights-card',
  });
}

// Console banner — helps users include version info when reporting issues.
console.info(
  '%c spatial-light-color-card %c WIP ',
  'color: #fff; background: #6366f1; font-weight: 700; border-radius: 3px 0 0 3px; padding: 2px 6px;',
  'color: #6366f1; background: #1e1b4b; border-radius: 0 3px 3px 0; padding: 2px 6px;'
);
