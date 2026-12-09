// Records the demo clips of the real card in headless Chromium, next to a simulated Home Assistant.
//
//   node scripts/record-demo.cjs hero   demo-out   # ~20 s overview (README hero)
//   node scripts/record-demo.cjs tour   demo-out   # every selection and scene feature, step by step
//   node scripts/record-demo.cjs mobile demo-out   # phone layout, touch input
//   node scripts/record-demo.cjs setup  demo-out   # setup wizard and plan editor
//   scripts/encode-demo.sh demo-out                # GIF and MP4 from the recorded masters
//
// Needs Playwright (npm install --no-save playwright && npx playwright install chromium) and ffmpeg.
// Options (environment): CHROMIUM_PATH, DEMO_FONT (a .ttf for the page), DEMO_FPS (default 25),
// DEMO_DPR (default 2), DEMO_STYLE (see scripts/demo/apartment.cjs), DEMO_DRY=1 (no video; stills only),
// DEMO_RANGE=a-b (record only frames a..b-1 into <story>-part-<a>.mp4; the earlier frames are played
// through without capturing, so a long story can be recorded in several short runs and joined).
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { openStage, StopRecording } = require('./demo/stage.cjs');
const { buildHome } = require('./demo/apartment.cjs');

const DRY = process.env.DEMO_DRY === '1';
const FPS = Number(process.env.DEMO_FPS || 25);
const RANGE = process.env.DEMO_RANGE ? process.env.DEMO_RANGE.split('-').map(Number) : null;
const DPR = Number(process.env.DEMO_DPR || 2);
const STYLE = process.env.DEMO_STYLE || 'night';

const living = n => 'light.living_' + n;

// Shared moves -------------------------------------------------------------------------------------------

// Drag on the mini colour wheel through a list of angles (degrees; 0 = right, negative = up).
async function wheelDrag(stage, angles, { radius = 0.62, ms = 1500, approach } = {}) {
  const w = await stage.box('#colorWheelMini');
  const r = Math.min(w.w, w.h) / 2 * radius;
  const pts = [];
  for (let k = 0; k < angles.length - 1; k++) {
    const from = angles[k], to = angles[k + 1], steps = Math.max(4, Math.round(Math.abs(to - from) / 6));
    for (let i = k ? 1 : 0; i <= steps; i++) {
      const a = (from + (to - from) * i / steps) * Math.PI / 180;
      pts.push([w.cx + Math.cos(a) * r, w.cy + Math.sin(a) * r]);
    }
  }
  await stage.drag(pts, { ms, approach, release: 160 });
}

async function slide(stage, selector, toFraction, { ms = 800, approach } = {}) {
  const s = await stage.box(selector);
  const value = await stage.page.evaluate(sel => {
    const el = window.demo.card.shadowRoot.querySelector(sel);
    return (el.value - el.min) / (el.max - el.min);
  }, selector);
  const pad = s.h / 2, x = f => s.x + pad + (s.w - 2 * pad) * f;
  await stage.drag([[x(value), s.cy], [x(toFraction), s.cy]], { ms, approach, release: 140 });
}

async function clickIn(stage, selector, options) {
  const b = await stage.box(selector);
  await stage.click(b.cx, b.cy, options);
}

async function expectSelected(stage, expected, what) {
  const got = await stage.selected();
  const want = [...expected].sort();
  assert.deepEqual(got, want, what + ': selected ' + JSON.stringify(got));
}

// A hand-drawn loop around the dining table (plan units), a little over one turn.
function tableLoop(scale = 1) {
  const pts = [];
  for (let deg = 150; deg <= 150 + 385; deg += 14) {
    const a = deg * Math.PI / 180;
    pts.push([870 + scale * 168 * Math.cos(a) * (1 + 0.06 * Math.sin(3 * a)), 335 + scale * 108 * Math.sin(a) * (1 + 0.05 * Math.cos(2 * a))]);
  }
  return pts;
}
const PENDANTS = ['light.dining_pendant_1', 'light.dining_pendant_2'];

const roomLights = (home, prefix) => home.lights.map(l => l.id).filter(id => id.startsWith('light.' + prefix));

// Stories ------------------------------------------------------------------------------------------------

async function hero(stage, home, check) {
  await stage.captionNow('Your lights, on your floor plan');
  await stage.showCursorAt(760, 520);
  await stage.wait(1300);
  await check('01-start');

  // Drag a box around the living room.
  await stage.caption('Drag a box to select lights');
  await stage.drag([await stage.at(52, 52), await stage.at(628, 458)], { ms: 850, approach: 620 });
  await expectSelected(stage, roomLights(home, 'living_'), 'box');
  await stage.wait(350);
  await check('02-box');

  // Colour wheel: the whole selection follows live.
  await stage.caption('Change their color together');
  await wheelDrag(stage, [28, -112, -66], { ms: 2100 });
  await stage.wait(300);
  await check('03-color');

  // Dim.
  await stage.caption('Dim them together, keeping their balance');
  await slide(stage, '#brightnessSlider', 0.38, { ms: 750 });
  await stage.wait(650);
  await check('04-dim');

  // Tap a room.
  await stage.caption('Tap a room to select all of it');
  await stage.click(...await stage.at(760, 215), { after: 420 });
  await expectSelected(stage, roomLights(home, 'kitchen_').concat(roomLights(home, 'dining_')), 'room tap');
  await clickIn(stage, '.color-preset[data-preset-color="#45d6b5"]', { after: 520 });
  await check('05-room');

  // Hold, then lasso an irregular group across rooms.
  await stage.caption('Hold, then draw around any group');
  const pts = [];
  for (const p of tableLoop()) pts.push(await stage.at(...p));
  await stage.drag(pts, { ms: 1500, hold: 430, approach: 520 });
  await expectSelected(stage, PENDANTS, 'lasso');
  await clickIn(stage, '.color-preset[data-preset-color="#ffb46b"]', { after: 480 });
  await check('06-lasso');

  // A door opens: its contact sensor changes, the light spills through.
  await stage.caption('When a door opens, light spills through');
  await stage.moveTo(...await stage.at(600, 700), 520);
  await stage.wait(250);
  await stage.external('binary_sensor.bedroom_door', 'on');
  await stage.wait(1500);
  await check('07-door');

  await stage.click(...await stage.at(18, 300), { after: 300 });
  await expectSelected(stage, [], 'deselect');
  await stage.caption('Spatial Lights Card for Home Assistant');
  await stage.wait(1500);
  await check('08-end');
}

async function tour(stage, home, check) {
  const steps = 10;
  let n = 0;
  const step = text => stage.caption(text, (++n) + ' / ' + steps);
  const livingIds = roomLights(home, 'living_');

  await stage.captionNow('Your lights, on your floor plan');
  await stage.showCursorAt(760, 520);
  await stage.wait(1500);

  await step('Drag a box around lights to select them');
  await stage.drag([await stage.at(52, 52), await stage.at(628, 458)], { ms: 950, approach: 650 });
  await expectSelected(stage, livingIds, 'box');
  await stage.wait(900);
  await check('01-box');

  await step('Turn the color wheel: the whole selection follows');
  await wheelDrag(stage, [28, -112, -66], { ms: 2400 });
  await stage.wait(700);
  await check('02-color');

  await step('Dim the group: every light keeps its share');
  await slide(stage, '#brightnessSlider', 0.36, { ms: 900 });
  await stage.wait(1100);
  await check('03-dim');

  await step('Undo and redo any change');
  await clickIn(stage, '#undoBtn', { after: 750 });
  await clickIn(stage, '#undoBtn', { after: 850 });
  await check('04-undo');
  await clickIn(stage, '#redoBtn', { after: 750 });
  await clickIn(stage, '#redoBtn', { after: 850 });
  await check('04-redo');

  await step('Tap a room to select all its lights');
  await stage.click(...await stage.at(760, 215), { after: 700 });
  await expectSelected(stage, roomLights(home, 'kitchen_').concat(roomLights(home, 'dining_')), 'room tap');
  await slide(stage, '#temperatureSlider', 0.62, { ms: 900 });
  await stage.wait(900);
  await check('05-room');

  await step('Hold still, then draw a lasso around any group');
  const pts = [];
  for (const p of tableLoop()) pts.push(await stage.at(...p));
  await stage.drag(pts, { ms: 1700, hold: 520, approach: 620 });
  await expectSelected(stage, PENDANTS, 'lasso');
  await stage.wait(500);
  await clickIn(stage, '.color-preset[data-preset-color="#ffb46b"]', { after: 800 });
  await check('06-lasso');

  await step('Multi-select: add or remove single lights');
  await stage.click(...await stage.at(18, 600), { after: 250 });
  await clickIn(stage, '#multiSelectToggle', { after: 500 });
  const accents = ['studio_accent_2', 'studio_accent_1', 'kids_night', 'bath_tub'];
  for (const id of accents) await stage.click(...await stage.light(id), { after: 380 });
  await expectSelected(stage, accents.map(id => 'light.' + id), 'multi-select');
  await clickIn(stage, '.color-preset[data-preset-color="#8b6cff"]', { after: 900 });
  await check('07-multi');
  await clickIn(stage, '#multiSelectToggle', { after: 400 });

  await step('Save how the selected lights look as a scene');
  await stage.click(...await stage.at(520, 330), { after: 800 });
  await expectSelected(stage, livingIds, 'living room tap');
  const save = await stage.box('[data-save-light-scene]');
  await stage.pressVisual(save.cx, save.cy);
  await stage.promptDialog({ title: 'homeassistant.local:8123 says', message: 'Save 8 lights as a Home Assistant scene:', value: 'Late night', typed: () => check('08-naming') });
  await stage.page.evaluate(() => { window.demo.promptAnswer = 'Late night'; window.demo.card.shadowRoot.querySelector('[data-save-light-scene]').click(); });
  await stage.wait(900);
  assert.ok(await stage.has('[data-matching-scene="scene.late_night"]'), 'the saved scene is listed');
  await check('08-saved');

  await step('Recall the scenes that match the selection');
  await clickIn(stage, '[data-matching-scene="scene.living_room_bright"]', { after: 1100 });
  await check('09-bright');
  await clickIn(stage, '[data-matching-scene="scene.living_room_movie_night"]', { after: 1300 });
  await check('09-movie');
  await clickIn(stage, '[data-matching-scene="scene.late_night"]', { after: 1200 });
  await check('09-late');

  await step('Doors follow their sensors, and so does the light');
  await stage.click(...await stage.at(18, 300), { after: 300 });
  await expectSelected(stage, [], 'deselect');
  await stage.moveTo(...await stage.at(640, 720), 600);
  await stage.wait(350);
  await stage.external('binary_sensor.bedroom_door', 'on');
  await stage.wait(1500);
  await check('10-door-open');
  await stage.external('binary_sensor.bedroom_door', 'off');
  await stage.wait(1000);
  await stage.external('binary_sensor.bedroom_door', 'on');
  await stage.wait(1300);

  await stage.caption('Spatial Lights Card for Home Assistant');
  await stage.wait(1800);
  await check('11-end');
}

async function mobile(stage, home, check) {
  const rgbOf = id => stage.page.evaluate(id => window.demo.states()[id].attributes.rgb_color, id);
  const wheelPoint = async (selector, deg, radius) => {
    const w = await stage.box(selector), r = Math.min(w.w, w.h) / 2 * radius, a = deg * Math.PI / 180;
    return [w.cx + Math.cos(a) * r, w.cy + Math.sin(a) * r];
  };

  await stage.captionNow('The same plan on a phone');
  await stage.wait(1400);
  await check('01-start');

  await stage.caption('Tap a room');
  await stage.click(...await stage.at(320, 235), { after: 700 });
  await expectSelected(stage, roomLights(home, 'living_'), 'room tap');

  // On touch, the small wheel applies the colour when the finger lifts.
  await stage.caption('Tap a color');
  const before = await rgbOf(living('ceiling_1'));
  await stage.click(...await wheelPoint('#colorWheelMini', -66, 0.62), { hold: 90, after: 800 });
  assert.notDeepEqual(await rgbOf(living('ceiling_1')), before, 'the tap on the wheel changed the colour');
  await check('02-color');

  // Holding the small wheel opens the full-screen picker; its colour is applied on release.
  await stage.caption('Hold the wheel for a bigger one');
  await stage.wait(250);
  await stage.click(...await wheelPoint('#colorWheelMini', 150, 0.3), { hold: 560, after: 500 });
  assert.ok(await stage.has('#colorWheelOverlay.visible'), 'the large picker opened');
  const from = await wheelPoint('#colorWheelLarge', -150, 0.5), to = await wheelPoint('#colorWheelLarge', 162, 0.74);
  await stage.drag([from, await wheelPoint('#colorWheelLarge', -178, 0.66), to], { ms: 1300, release: 260 });
  await stage.wait(250);
  await check('03-picker');
  await clickIn(stage, '#colorWheelDoneBtn', { after: 900 });
  assert.ok(!await stage.has('#colorWheelOverlay.visible'), 'the large picker closed');
  await check('04-picked');

  await stage.caption('Recall a scene');
  await clickIn(stage, '[data-matching-scene="scene.living_room_movie_night"]', { after: 1300 });
  await check('05-scene');

  await stage.caption('Hold, then lasso any group');
  const pts = [];
  for (const p of tableLoop(1.14)) pts.push(await stage.at(...p));
  await stage.drag(pts, { ms: 1500, hold: 480 });
  await expectSelected(stage, PENDANTS, 'lasso');
  await stage.wait(300);
  await clickIn(stage, '.color-preset[data-preset-color="#ff5d8f"]', { after: 800 });
  await check('06-lasso');

  await stage.caption('Dim');
  await slide(stage, '#brightnessSlider', 0.3, { ms: 800 });
  await stage.wait(1000);
  await check('07-dim');

  await stage.caption('Spatial Lights Card');
  await stage.wait(1500);
}

// Guided setup: the wizard and the plan editor from the card's visual editor, on a small home.
const SETUP_LIGHTS = /^light\.(living_(ceiling_1|ceiling_2|floor_lamp|tv)|kitchen_counter_(1|3)|dining_pendant_1)$/;
// What Home Assistant hands a newly added card: no lights yet, setup pending. Everything else is the card's default.
const SETUP_CARD = { type: 'custom:spatial-light-color-card', entities: [], positions: {}, title: '', setup_pending: true };

async function setup(stage, home, check) {
  const ed = sel => stage.box(sel, 'editor');
  const press = async (sel, options) => { const b = await ed(sel); await stage.click(b.cx, b.cy, options); };
  // A point on the editor's plan, as fractions of its drawing area (looked up each time: the area moves when toolbars appear).
  const plan = async (fx, fy) => { const b = await ed('.geometry-hit'); return [b.x + b.w * fx, b.y + b.h * fy]; };

  // A new card's editor opens the setup wizard by itself: layout, lights, review.
  await stage.captionNow('A new card starts with a setup wizard');
  await stage.showCursorAt(700, 640);
  await stage.wait(1500);
  assert.ok(await stage.has('.setup-dialog[open]', 'editor'), 'the wizard opened by itself');
  await check('01-wizard');
  await press('[data-setup-mode="draw"]', { after: 600 });
  await press('#setupApply', { after: 900 });
  await check('02-lights');
  await press('#setupApply', { after: 900 });
  await check('02-review');
  await press('#setupApply', { after: 700 });

  await stage.caption('Draw the walls');
  const walls = [[[0.1, 0.14], [0.9, 0.14]], [[0.9, 0.14], [0.9, 0.86]], [[0.9, 0.86], [0.1, 0.86]], [[0.1, 0.86], [0.1, 0.14]], [[0.56, 0.14], [0.56, 0.62]]];
  for (const [a, b] of walls) await stage.drag([await plan(...a), await plan(...b)], { ms: 520, approach: 380, release: 80 });
  await stage.wait(400);
  await check('03-walls');

  await stage.caption('Add a door');
  await press('[data-ge-mode="door"]', { after: 300 });
  await stage.click(...await plan(0.56, 0.42), { after: 700 });
  await check('04-door');

  await stage.caption('Tap where each light is');
  await press('[data-ge-mode="place"]', { after: 500 });
  // The editor offers the lights one after another: kitchen first, then the living room.
  const spots = [[0.73, 0.5], [0.66, 0.22], [0.82, 0.22], [0.24, 0.3], [0.42, 0.3], [0.16, 0.76], [0.44, 0.74]];
  for (const spot of spots) await stage.click(...await plan(...spot), { after: 330 });
  await stage.wait(500);
  await check('05-placed');

  await press('[data-ge-action="apply"]', { after: 500 });
  await stage.caption('Done: your plan and your lights, ready to use');
  const cfg = await stage.page.evaluate(() => { const c = window.demo.card._config; return { lights: c.entities.length, placed: Object.keys(c.positions).length, walls: c.floorplan_geometry?.walls.length }; });
  assert.deepEqual(cfg, { lights: 7, placed: 7, walls: 5 }, 'the applied layout');
  await stage.moveTo(820, 840, 500);
  await stage.wait(2200);
  await check('06-applied');
}

const STORIES = {
  hero: { run: hero, width: 960, height: 808, config: { show_matching_scenes: false, show_save_scene: false } },
  tour: { run: tour, width: 960, height: 920 },
  setup: { run: setup, width: 960, height: 900, editor: true, prepare: home => { home.lights = home.lights.filter(l => SETUP_LIGHTS.test(l.id)); home.scenes = []; home.cardConfig = SETUP_CARD; } },
  mobile: { run: mobile, width: 390, height: 624, mobile: true, config: { light_size: 16, show_multi_select: false, show_save_scene: false } },
};

// Runner -------------------------------------------------------------------------------------------------

(async () => {
  const name = process.argv[2] || 'hero';
  const out = path.resolve(process.argv[3] || 'demo-out');
  const story = STORIES[name];
  if (!story) throw Error('Unknown story "' + name + '". Stories: ' + Object.keys(STORIES).join(', '));
  fs.mkdirSync(out, { recursive: true });
  const home = buildHome(STYLE);
  if (story.prepare) story.prepare(home);
  Object.assign(home.cardConfig, story.config || {});
  const stage = await openStage({ home, width: story.width, height: story.height, dpr: DPR, fps: FPS, mobile: !!story.mobile, editor: !!story.editor, range: RANGE });
  const started = Date.now();
  const marks = [];
  const check = async label => {
    marks.push({ label, at: Number(stage.seconds.toFixed(2)) });
    if (DRY) await stage.still(path.join(out, name + '-' + label + '.png'));
  };
  try {
    if (!DRY) stage.record(path.join(out, name + (RANGE ? '-part-' + String(RANGE[0]).padStart(5, '0') : '-master') + '.mp4'));
    try { await story.run(stage, home, check); } catch (err) { if (!(err instanceof StopRecording)) throw err; }
    assert.deepEqual(stage.errors, [], 'page errors');
    for (const w of new Set(stage.warnings)) console.log('browser warning: ' + w);
  } finally {
    await stage.finish();
  }
  if (!RANGE) fs.writeFileSync(path.join(out, name + '-marks.json'), JSON.stringify({ fps: FPS, frames: stage.frames, marks }, null, 1));
  console.log(name + ': ' + stage.frames + ' frames (' + stage.seconds.toFixed(1) + ' s of video) in ' + ((Date.now() - started) / 1000).toFixed(0) + ' s');
})().catch(err => { console.error(err); process.exitCode = 1; });
