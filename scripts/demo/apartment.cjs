// The simulated home used by the demo recordings: a furnished apartment drawn with the card's own
// floor-plan geometry (rooms, walls, doors, furniture), 36 lights and a few scenes.
// Plan units are arbitrary; the card converts them to percentages.
'use strict';

const W = 1600, H = 900;

// Kelvin to RGB (Tanner Helland's approximation), as Home Assistant reports rgb_color for white lights.
function kelvinRgb(k) {
  const t = k / 100;
  const clamp = v => Math.round(Math.min(255, Math.max(0, v)));
  const r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592);
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  return [clamp(r), clamp(g), clamp(b)];
}

// Rooms: [name, left, top, right, bottom, label x, label y]
const ROOMS = [
  ['Living room', 40, 40, 640, 470, 330, 66],
  ['Kitchen', 640, 40, 1100, 470, 870, 196],
  ['Office', 1100, 40, 1560, 470, 1440, 445],
  ['Hall', 420, 470, 1560, 600, 690, 580],
  ['Bedroom', 40, 470, 420, 860, 230, 580],
  ['Bath', 420, 600, 700, 860, 575, 840],
  ['Kids', 700, 600, 1120, 860, 965, 838],
  ['Studio', 1120, 600, 1560, 860, 1400, 838],
];

// Lights: id, name, x, y, icon, colour (kelvin number or [r,g,b]), brightness 0-255 (0 = off), glow radius class.
// Radius classes: 'l' ceiling, 'm' lamp, 's' accent.
const LIGHTS = [
  // Living room
  ['living_ceiling_1', 'Living ceiling 1', 200, 150, 'mdi:light-recessed', 2700, 150, 'l'],
  ['living_ceiling_2', 'Living ceiling 2', 440, 150, 'mdi:light-recessed', 2700, 150, 'l'],
  ['living_ceiling_3', 'Living ceiling 3', 320, 340, 'mdi:light-recessed', 2700, 130, 'l'],
  ['living_tv', 'TV backlight', 70, 250, 'mdi:led-strip-variant', [112, 96, 255], 190, 'm'],
  ['living_floor_lamp', 'Floor lamp', 585, 420, 'mdi:floor-lamp', 2400, 215, 'm'],
  ['living_reading', 'Reading lamp', 465, 255, 'mdi:lamp', 2500, 180, 'm'],
  ['living_shelf', 'Shelf light', 150, 438, 'mdi:led-strip', [255, 120, 60], 150, 's'],
  ['living_plant', 'Plant light', 90, 90, 'mdi:spotlight', [255, 150, 70], 140, 's'],
  // Kitchen and dining
  ['kitchen_counter_1', 'Counter 1', 730, 100, 'mdi:light-recessed', 3400, 215, 'm'],
  ['kitchen_counter_2', 'Counter 2', 850, 100, 'mdi:light-recessed', 3400, 215, 'm'],
  ['kitchen_counter_3', 'Counter 3', 970, 100, 'mdi:light-recessed', 3400, 215, 'm'],
  ['kitchen_cabinet', 'Cabinet strip', 1072, 215, 'mdi:led-strip', 3000, 150, 's'],
  ['dining_pendant_1', 'Dining pendant 1', 810, 335, 'mdi:ceiling-light', 2500, 205, 'm'],
  ['dining_pendant_2', 'Dining pendant 2', 930, 335, 'mdi:ceiling-light', 2500, 205, 'm'],
  // Office
  ['office_ceiling', 'Office ceiling', 1330, 255, 'mdi:ceiling-light', 3800, 150, 'l'],
  ['office_desk', 'Desk lamp', 1215, 92, 'mdi:desk-lamp', 4200, 215, 'm'],
  ['office_monitor', 'Monitor light', 1370, 72, 'mdi:led-strip-variant', [70, 150, 255], 185, 'm'],
  ['office_shelf', 'Bookcase light', 1528, 300, 'mdi:led-strip', [255, 140, 70], 150, 's'],
  // Hall
  ['hall_1', 'Hall 1', 486, 535, 'mdi:light-recessed', 2900, 235, 'l'],
  ['hall_2', 'Hall 2', 800, 535, 'mdi:light-recessed', 2900, 185, 'm'],
  ['hall_3', 'Hall 3', 1080, 535, 'mdi:light-recessed', 2900, 185, 'm'],
  ['hall_4', 'Hall 4', 1360, 535, 'mdi:light-recessed', 2900, 185, 'm'],
  // Bedroom (dark at the start: one dim bedside lamp)
  ['bedroom_ceiling', 'Bedroom ceiling', 230, 640, 'mdi:ceiling-light', 2700, 0, 'l'],
  ['bedroom_bedside_left', 'Bedside left', 92, 818, 'mdi:lamp', 2200, 70, 's'],
  ['bedroom_bedside_right', 'Bedside right', 368, 818, 'mdi:lamp', 2200, 0, 's'],
  ['bedroom_wardrobe', 'Wardrobe strip', 150, 502, 'mdi:led-strip', 2700, 0, 's'],
  // Bath
  ['bath_ceiling', 'Bath ceiling', 590, 735, 'mdi:ceiling-light', 4000, 150, 'm'],
  ['bath_mirror', 'Mirror light', 455, 792, 'mdi:vanity-light', 4600, 190, 's'],
  ['bath_tub', 'Bath niche', 662, 640, 'mdi:spotlight', [80, 200, 235], 150, 's'],
  // Kids
  ['kids_ceiling', 'Kids ceiling', 910, 725, 'mdi:ceiling-light', 3000, 130, 'l'],
  ['kids_night', 'Night light', 742, 828, 'mdi:lamp', [255, 110, 170], 180, 's'],
  ['kids_desk', 'Kids desk', 1070, 640, 'mdi:desk-lamp', 3600, 190, 's'],
  // Studio
  ['studio_ceiling', 'Studio ceiling', 1340, 725, 'mdi:ceiling-light', 2700, 110, 'l'],
  ['studio_accent_1', 'Studio accent 1', 1152, 828, 'mdi:led-strip-variant', [255, 70, 150], 190, 'm'],
  ['studio_accent_2', 'Studio accent 2', 1528, 828, 'mdi:led-strip-variant', [60, 190, 230], 190, 'm'],
  ['studio_piano', 'Piano lamp', 1470, 650, 'mdi:lamp', 2500, 170, 's'],
];

const RADIUS = { l: 36, m: 27, s: 17 }; // glow diameter, % of canvas width
// Bright core with a long soft tail: [distance %, strength].
const FALLOFF = [[0, 1], [8, 0.8], [20, 0.5], [38, 0.26], [58, 0.11], [80, 0.03], [100, 0]];

function buildPlan(style) {
  const s = style;
  const rect = ([name, l, t, r, b]) => ({
    name, showName: false,
    points: [{ x: l, y: t }, { x: r, y: t }, { x: r, y: b }, { x: l, y: b }],
    color: s.floor[name] || s.floor.default, opacity: s.floorOpacity, borderWidth: 0,
  });
  const wall = (x1, y1, x2, y2, thickness = s.innerWall) => ({ x1, y1, x2, y2, thickness });
  const f = (type, x, y, w, h, angle = 0, color = s.furniture, extra = {}) => ({ type, x, y, w, h, angle, color, ...extra });
  const O = s.outerWall;
  const walls = [
    // Shell
    wall(40, 40, 1560, 40, O), wall(1560, 40, 1560, 860, O), wall(1560, 860, 40, 860, O), wall(40, 860, 40, 40, O),
    // Living | kitchen: a short stub at the top, a column at the bottom, open in between
    wall(640, 40, 640, 130), wall(640, 400, 640, 470),
    // Kitchen | office
    wall(1100, 40, 1100, 470),
    // Top band | hall and bedroom
    wall(40, 470, 1560, 470),
    // Bedroom | hall and bath
    wall(420, 470, 420, 860),
    // Hall | bottom rooms
    wall(420, 600, 1560, 600),
    wall(700, 600, 700, 860), wall(1120, 600, 1120, 860),
  ];
  const openings = [
    // Passages (always open)
    { type: 'passage', x: 520, y: 470, length: 120, angle: 0 },   // living -> hall
    { type: 'passage', x: 870, y: 470, length: 110, angle: 0 },   // kitchen -> hall
    // Doors
    { type: 'door', x: 420, y: 535, length: 74, angle: 90, entity: 'binary_sensor.bedroom_door', flipH: true }, // bedroom, closed at the start
    { type: 'door', x: 1330, y: 470, length: 74, angle: 0 },                    // office (open)
    { type: 'door', x: 560, y: 600, length: 70, angle: 0, entity: 'binary_sensor.bath_door' },  // bath (closed)
    { type: 'door', x: 910, y: 600, length: 74, angle: 0, flipV: true },        // kids (open)
    { type: 'door', x: 1340, y: 600, length: 74, angle: 0, flipV: true, flipH: true }, // studio (open)
    { type: 'door', x: 1560, y: 535, length: 80, angle: 90, entity: 'binary_sensor.front_door' }, // front door (closed)
    // Windows
    { type: 'window', x: 330, y: 40, length: 260, angle: 0 }, { type: 'window', x: 870, y: 40, length: 160, angle: 0 },
    { type: 'window', x: 1330, y: 40, length: 200, angle: 0 }, { type: 'window', x: 40, y: 690, length: 150, angle: 90 },
    { type: 'window', x: 910, y: 860, length: 160, angle: 0 }, { type: 'window', x: 1340, y: 860, length: 180, angle: 0 },
  ];
  const furniture = [
    // Living room: TV on the west wall, sectional facing it
    f('rug', 270, 250, 300, 230, 0, s.rug),
    f('tv', 62, 250, 150, 26, -90),
    f('sectional', 360, 250, 230, 190, 90),
    f('roundTable', 215, 250, 80, 80),
    f('bookcase', 180, 448, 240, 30, 0),
    f('indoorPalm', 90, 90, 70, 70),
    f('chair', 560, 345, 62, 62, -120),
    f('plant', 600, 80, 44, 44),
    // Kitchen and dining
    f('fridge', 1062, 78, 60, 60, 0),
    f('stove', 790, 68, 64, 44, 0),
    f('sink', 910, 68, 70, 44, 0),
    f('dishwasher', 990, 68, 56, 44, 0),
    f('dresser', 1076, 250, 150, 36, 90),
    f('rug', 870, 335, 300, 170, 0, s.rug),
    f('table', 870, 335, 200, 96, 0),
    f('chair', 810, 268, 44, 44, 180), f('chair', 930, 268, 44, 44, 180),
    f('chair', 810, 402, 44, 44, 0), f('chair', 930, 402, 44, 44, 0),
    // Office
    f('rug', 1330, 270, 260, 180, 0, s.rug),
    f('desk', 1300, 84, 260, 68, 0),
    f('chair', 1300, 160, 52, 52, 0),
    f('bookcase', 1538, 300, 230, 30, 90),
    f('sofa', 1134, 300, 170, 58, 90),
    f('plant', 1135, 435, 44, 44),
    // Hall
    f('dresser', 1210, 488, 130, 28, 0),
    f('plant', 1525, 490, 40, 40),
    f('rug', 990, 535, 420, 64, 0, s.rug),
    // Bedroom
    f('rug', 230, 720, 300, 150, 0, s.rug),
    f('bed', 230, 752, 190, 200, 180),
    f('dresser', 92, 822, 56, 50, 0), f('dresser', 368, 822, 56, 50, 0),
    f('wardrobe', 150, 498, 200, 44, 0),
    f('chair', 345, 520, 50, 50, 35),
    // Bath
    f('bathtub', 610, 640, 160, 68, 0),
    f('vanity', 448, 790, 46, 110, 0),
    f('toilet', 650, 815, 44, 62, 90),
    // Kids
    f('rug', 915, 745, 190, 130, 0, s.rug),
    f('bed', 770, 765, 110, 180, 180),
    f('desk', 1050, 632, 130, 50, 0),
    f('chair', 1050, 690, 40, 40, 0),
    f('tallDresser', 1092, 820, 44, 70, 0),
    // Studio
    f('rug', 1340, 745, 250, 150, 0, s.rug),
    f('piano', 1440, 640, 170, 66, 0),
    f('sofa', 1250, 832, 190, 54, 180),
    f('fishTank', 1150, 700, 40, 120, 0),
    f('indoorPalm', 1520, 760, 64, 64),
  ];
  const texts = ROOMS.map(([name, , , , , x, y]) => ({ text: name.toUpperCase(), x, y, size: s.labelSize, color: s.label }));
  return { width: W, height: H, skin: s.skin || 'default', areas: ROOMS.map(rect), walls, openings, furniture, texts };
}

// Visual styles for the plan (DEMO_STYLE). `night` is the default.
const STYLES = {
  night: {
    theme: 'dark', skin: 'default',
    floor: { default: '#8fa3c0', Hall: '#7f8ea6', Bath: '#7fb0c0', Kitchen: '#93a4b8' }, floorOpacity: 0.07,
    furniture: '#7c8798', rug: '#5d6a80', label: '#7e8a9c', labelSize: 15, innerWall: 7, outerWall: 10,
    tokens: { card_background: '#0d1017', secondary_text_color: '#aab3c2' },
    // The light field's shadow edges are hard at any resolution; a small blur gives them a penumbra.
    css: '.shared-light-field{filter:blur(3px)}',
  },
  charcoal: {
    theme: 'dark', skin: 'default',
    floor: { default: '#ffffff' }, floorOpacity: 0.035,
    furniture: '#8a8680', rug: '#6a655e', label: '#8a8680', labelSize: 15, innerWall: 7, outerWall: 11,
    tokens: { card_background: '#121212', secondary_text_color: '#b8b4ad' },
  },
  tron: {
    theme: 'dark', skin: 'tron',
    floor: { default: '#22d3ee' }, floorOpacity: 0.04,
    furniture: '#2f6f80', rug: '#1e4b57', label: '#7de3ff', labelSize: 15, innerWall: 5, outerWall: 8, tokens: {},
  },
  paper: {
    theme: 'light', skin: 'odnetnin',
    floor: { default: '#c9b79a' }, floorOpacity: 0.12,
    furniture: '#9a9488', rug: '#bdb5a6', label: '#6d675c', labelSize: 15, innerWall: 8, outerWall: 12, tokens: {},
  },
};

function buildHome(styleName = 'night') {
  const style = STYLES[styleName];
  if (!style) throw Error('Unknown style: ' + styleName);
  const plan = buildPlan(style);
  const lights = LIGHTS.map(([key, name, x, y, icon, colour, brightness, radius]) => ({
    id: 'light.' + key, name, x, y, icon, radius, area: key.split('_')[0].replace('dining', 'kitchen'),
    kelvin: typeof colour === 'number' ? colour : null,
    rgb: typeof colour === 'number' ? kelvinRgb(colour) : colour,
    brightness,
  }));
  const ids = lights.map(l => l.id);
  const of = prefix => ids.filter(id => id.startsWith('light.' + prefix));
  const on = (brightness, colour) => typeof colour === 'number'
    ? { state: 'on', brightness, color_temp_kelvin: colour } : { state: 'on', brightness, rgb_color: colour };
  const living = of('living_');
  // Scenes that exist in the simulated Home Assistant from the start.
  const scenes = [
    { id: 'scene.living_room_movie_night', name: 'Movie night', entities: {
      'light.living_ceiling_1': { state: 'off' }, 'light.living_ceiling_2': { state: 'off' }, 'light.living_ceiling_3': { state: 'off' },
      'light.living_tv': on(200, [90, 80, 255]), 'light.living_floor_lamp': on(70, [255, 96, 40]),
      'light.living_reading': { state: 'off' }, 'light.living_shelf': on(120, [255, 60, 120]), 'light.living_plant': on(90, [120, 70, 255]) } },
    { id: 'scene.living_room_bright', name: 'Bright', entities: Object.fromEntries(living.map(id => [id, on(255, 3600)])) },
    { id: 'scene.living_room_evening', name: 'Evening', entities: Object.fromEntries(living.map(id => {
      const l = lights.find(l => l.id === id);
      return [id, l.kelvin ? on(l.brightness, l.kelvin) : on(l.brightness, l.rgb)];
    })) },
  ];
  const sensors = [
    { id: 'binary_sensor.bedroom_door', name: 'Bedroom door', state: 'off', device_class: 'door' },
    { id: 'binary_sensor.bath_door', name: 'Bath door', state: 'off', device_class: 'door' },
    { id: 'binary_sensor.front_door', name: 'Front door', state: 'off', device_class: 'door' },
  ];
  const cardConfig = {
    type: 'custom:spatial-light-color-card',
    entities: ids,
    positions: Object.fromEntries(lights.map(l => [l.id, { x: 100 * l.x / W, y: 100 * l.y / H }])),
    aspect_ratio: W + ':' + H,
    floorplan_geometry: plan,
    dynamic_doors: true,
    theme_mode: style.theme,
    label_mode: 'none',
    light_size: 22,
    controls_below: true,
    always_show_controls: true,
    show_live_colors: false,
    color_presets: ['#ffb46b', '#ff5d8f', '#8b6cff', '#4fb4ff', '#45d6b5'],
    undo: true, undo_external: false,
    selection_shape: 'hold_lasso',
    show_multi_select: true,
    tap_room_to_select: true,
    auto_room_detection: true,
    relative_brightness: true,
    show_save_scene: true,
    show_matching_scenes: true,
    glow_renderer: 'shared',
    shared_field_resolution: 640,
    glow: { enabled: true, shape: 'round', width: RADIUS.m + '%', length: RADIUS.m + '%', intensity: 1, scale_with_brightness: true, gradient_stops: FALLOFF },
    ...(style.css ? { custom_css: style.css } : {}),
    ...(Object.keys(style.tokens || {}).length ? { theme: style.tokens } : {}),
    glow_overrides: Object.fromEntries(lights.filter(l => l.radius !== 'm').map(l => [l.id, { width: RADIUS[l.radius] + '%', length: RADIUS[l.radius] + '%' }])),
  };
  return { style, plan, lights, scenes, sensors, cardConfig, W, H, rooms: ROOMS };
}

module.exports = { buildHome, STYLES, kelvinRgb, W, H };
