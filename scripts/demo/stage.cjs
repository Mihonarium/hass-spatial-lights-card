// Recording stage: loads the real card into headless Chromium next to a simulated Home Assistant, and
// records it frame by frame on a virtual clock, so the result does not depend on how fast the machine is.
//
// Every frame: input events are sent to the page, the page's clock advances by one frame (timers and
// requestAnimationFrame run), CSS animations and transitions are stepped by the same amount, and a
// screenshot is taken.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const CARD = path.resolve(__dirname, '../../hass-spatial-lights-card.js');

function playwright() {
  try { return require('playwright'); } catch (_) { return require('playwright-core'); }
}

// A few Material Design Icons paths (Pictogrammers, Apache 2.0) for the stand-in <ha-icon>.
const MDI = {
  'checkbox-multiple-marked-outline': 'M20,16V10H22V16A2,2 0 0,1 20,18H8C6.89,18 6,17.1 6,16V4C6,2.89 6.89,2 8,2H16V4H8V16H20M10.91,7.08L14,10.17L20.59,3.58L22,5L14,13L9.5,8.5L10.91,7.08M16,20V22H4A2,2 0 0,1 2,20V7H4V20H16Z',
  'lightbulb': 'M12,2A7,7 0 0,0 5,9C5,11.38 6.19,13.47 8,14.74V17A1,1 0 0,0 9,18H15A1,1 0 0,0 16,17V14.74C17.81,13.47 19,11.38 19,9A7,7 0 0,0 12,2M9,21A1,1 0 0,0 10,22H14A1,1 0 0,0 15,21V20H9V21Z',
  'ceiling-light': 'M8,9H11V4H13V9H16L20,17H4L8,9M14,18A2,2 0 0,1 12,20A2,2 0 0,1 10,18H14Z',
  'floor-lamp': 'M15,2L17,9H7L9,2M11,10H13V20H16V22H8V20H11V10Z',
  'lamp': 'M8,2H16L20,14H4L8,2M11,15H13V20H18V22H6V20H11V15Z',
  'desk-lamp': 'M10.85,2L9.18,4.5L10.32,5.25L7.14,10C7.1,10 7.05,10 7,10A2,2 0 0,0 5,12C5,12.94 5.66,13.75 6.58,13.95L10.62,20H7V22H17V20H13L8.53,13.28C8.83,12.92 9,12.47 9,12C9,11.7 8.93,11.4 8.8,11.13L12,6.37C11.78,8.05 12.75,9.89 14.45,11L18.89,4.37C17.2,3.24 15.12,3.04 13.65,3.87L10.85,2M18.33,7L16.67,9.5C17.35,9.95 18.29,9.77 18.75,9.08C19.21,8.39 19,7.46 18.33,7Z',
  'light-recessed': 'M12 7C6.5 7 2 9.46 2 12.5S6.5 18 12 18 22 15.54 22 12.5 17.5 7 12 7M16.5 10C16.5 10.4 14.9 11.54 12 11.54S7.5 10.4 7.5 10C7.5 9.91 7.65 9.74 7.9 9.55C9.06 9.21 10.44 9 12 9S14.94 9.21 16.1 9.55C16.35 9.74 16.5 9.91 16.5 10M12 16C7.12 16 4 13.93 4 12.5C4 11.81 4.73 11 6.03 10.29C6.3 11.83 8.87 13.04 12 13.04C15.13 13.04 17.7 11.83 17.97 10.29C19.27 11 20 11.81 20 12.5C20 13.93 16.88 16 12 16Z',
  'led-strip': 'M2.81,8.46L14.83,20.5L15.54,19.78L16.95,21.19L18.36,19.78L16.95,18.36L18.36,16.95L19.78,18.36L21.19,16.95L19.78,15.54L20.5,14.83L8.46,2.81L2.81,8.46M5.64,8.46L8.46,5.64L17.66,14.83L14.83,17.66L5.64,8.46M7.05,8.46L8.46,9.88L9.88,8.46L8.46,7.05L7.05,8.46M9.17,10.59L10.59,12L12,10.59L10.59,9.17L9.17,10.59M11.29,12.71L12.71,14.12L14.12,12.71L12.71,11.29L11.29,12.71M13.41,14.83L14.83,16.24L16.24,14.83L14.83,13.41L13.41,14.83Z',
  'led-strip-variant': 'M2.95 3L2 6.91L19.34 11.25L20.29 7.34L2.95 3M6.09 6.89L4.16 6.41L4.64 4.46L6.57 4.94L6.09 6.89M9.94 7.86L8 7.38L8.5 5.42L10.42 5.91L9.94 7.86M13.8 8.82L11.87 8.34L12.35 6.39L14.27 6.87L13.8 8.82M17.65 9.79L15.72 9.31L16.2 7.35L18.13 7.84L17.65 9.79M4.66 12.75L3.71 16.66L21.05 21L22 17.1L4.66 12.75M7.8 16.65L5.88 16.16L6.35 14.21L8.28 14.69L7.8 16.65M11.65 17.61L9.73 17.13L10.2 15.18L12.13 15.66L11.65 17.61M15.5 18.58L13.58 18.09L14.06 16.14L16 16.62L15.5 18.58M19.36 19.54L17.43 19.06L17.91 17.11L19.84 17.59L19.36 19.54M6.25 12.11L11 10.2L17.75 11.89L13 13.8L6.25 12.11Z',
  'spotlight': 'M2,6L7.09,8.55C6.4,9.5 6,10.71 6,12C6,13.29 6.4,14.5 7.09,15.45L2,18V6M6,3H18L15.45,7.09C14.5,6.4 13.29,6 12,6C10.71,6 9.5,6.4 8.55,7.09L6,3M22,6V18L16.91,15.45C17.6,14.5 18,13.29 18,12C18,10.71 17.6,9.5 16.91,8.55L22,6M18,21H6L8.55,16.91C9.5,17.6 10.71,18 12,18C13.29,18 14.5,17.6 15.45,16.91L18,21M12,8A4,4 0 0,1 16,12A4,4 0 0,1 12,16A4,4 0 0,1 8,12A4,4 0 0,1 12,8M12,10A2,2 0 0,0 10,12A2,2 0 0,0 12,14A2,2 0 0,0 14,12A2,2 0 0,0 12,10Z',
  'vanity-light': 'M22 20H16C16 18.34 17.34 13 19 13S22 18.34 22 20M12 13C10.34 13 9 18.34 9 20H15C15 18.34 13.66 13 12 13M5 13C3.34 13 2 18.34 2 20H8C8 18.34 6.66 13 5 13M14.82 6C14.26 4.44 12.53 3.64 11 4.2C10.14 4.5 9.5 5.17 9.18 6H2V8H4V12H6V8H9.18C9.5 8.85 10.15 9.5 11 9.82V12H13V9.82C13.85 9.5 14.5 8.85 14.82 8H18V12H20V8H22V6H14.82Z',
  'wall-sconce': 'M11,4L7,13H19L15,4H11M4,14V22H6V19H14V14H12V17H6V14H4Z',
  'lightbulb-group': 'M15 14V16A1 1 0 0 1 14 17H10A1 1 0 0 1 9 16V14A5 5 0 1 1 15 14M14 18H10V19A1 1 0 0 0 11 20H13A1 1 0 0 0 14 19M7 19V18H5V19A1 1 0 0 0 6 20H7.17A2.93 2.93 0 0 1 7 19M5 10A6.79 6.79 0 0 1 5.68 7A4 4 0 0 0 4 14.45V16A1 1 0 0 0 5 17H7V14.88A6.92 6.92 0 0 1 5 10M17 18V19A2.93 2.93 0 0 1 16.83 20H18A1 1 0 0 0 19 19V18M18.32 7A6.79 6.79 0 0 1 19 10A6.92 6.92 0 0 1 17 14.88V17H19A1 1 0 0 0 20 16V14.45A4 4 0 0 0 18.32 7Z',
  'undo': 'M12.5,8C9.85,8 7.45,9 5.6,10.6L2,7V16H11L7.38,12.38C8.77,11.22 10.54,10.5 12.5,10.5C16.04,10.5 19.05,12.81 20.1,16L22.47,15.22C21.08,11.03 17.15,8 12.5,8Z',
  'redo': 'M18.4,10.6C16.55,9 14.15,8 11.5,8C6.85,8 2.92,11.03 1.54,15.22L3.9,16C4.95,12.81 7.95,10.5 11.5,10.5C13.45,10.5 15.23,11.22 16.62,12.38L13,16H22V7L18.4,10.6Z',
  'power': 'M16.56,5.44L15.11,6.89C16.84,7.94 18,9.83 18,12A6,6 0 0,1 12,18A6,6 0 0,1 6,12C6,9.83 7.16,7.94 8.88,6.88L7.44,5.44C5.36,6.88 4,9.28 4,12A8,8 0 0,0 12,20A8,8 0 0,0 20,12C20,9.28 18.64,6.88 16.56,5.44M13,3H11V13H13',
  'palette': 'M17.5,12A1.5,1.5 0 0,1 16,10.5A1.5,1.5 0 0,1 17.5,9A1.5,1.5 0 0,1 19,10.5A1.5,1.5 0 0,1 17.5,12M14.5,8A1.5,1.5 0 0,1 13,6.5A1.5,1.5 0 0,1 14.5,5A1.5,1.5 0 0,1 16,6.5A1.5,1.5 0 0,1 14.5,8M9.5,8A1.5,1.5 0 0,1 8,6.5A1.5,1.5 0 0,1 9.5,5A1.5,1.5 0 0,1 11,6.5A1.5,1.5 0 0,1 9.5,8M6.5,12A1.5,1.5 0 0,1 5,10.5A1.5,1.5 0 0,1 6.5,9A1.5,1.5 0 0,1 8,10.5A1.5,1.5 0 0,1 6.5,12M12,3A9,9 0 0,0 3,12A9,9 0 0,0 12,21A1.5,1.5 0 0,0 13.5,19.5C13.5,19.11 13.35,18.76 13.11,18.5C12.88,18.23 12.73,17.88 12.73,17.5A1.5,1.5 0 0,1 14.23,16H16A5,5 0 0,0 21,11C21,6.58 16.97,3 12,3Z',
  'eye': 'M12,9A3,3 0 0,0 9,12A3,3 0 0,0 12,15A3,3 0 0,0 15,12A3,3 0 0,0 12,9M12,17A5,5 0 0,1 7,12A5,5 0 0,1 12,7A5,5 0 0,1 17,12A5,5 0 0,1 12,17M12,4.5C7,4.5 2.73,7.61 1,12C2.73,16.39 7,19.5 12,19.5C17,19.5 21.27,16.39 23,12C21.27,7.61 17,4.5 12,4.5Z',
  'link': 'M3.9,12C3.9,10.29 5.29,8.9 7,8.9H11V7H7A5,5 0 0,0 2,12A5,5 0 0,0 7,17H11V15.1H7C5.29,15.1 3.9,13.71 3.9,12M8,13H16V11H8V13M17,7H13V8.9H17C18.71,8.9 20.1,10.29 20.1,12C20.1,13.71 18.71,15.1 17,15.1H13V17H17A5,5 0 0,0 22,12A5,5 0 0,0 17,7Z',
  'close': 'M19,6.41L17.59,5L12,10.59L6.41,5L5,6.41L10.59,12L5,17.59L6.41,19L12,13.41L17.59,19L19,17.59L13.41,12L19,6.41Z',
  'check': 'M21,7L9,19L3.5,13.5L4.91,12.09L9,16.17L19.59,5.59L21,7Z',
};

function pageHtml({ width, mobile, font, background }) {
  const fontFace = font ? `@font-face{font-family:"DemoSans";src:url(data:font/ttf;base64,${fs.readFileSync(font).toString('base64')});font-weight:100 900;}` : '';
  const sans = (font ? '"DemoSans",' : '') + 'Roboto,"Segoe UI",system-ui,sans-serif';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
${fontFace}
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:${background};overflow:hidden}
body{font-family:${sans};color:#e8ecf3;-webkit-font-smoothing:antialiased;
  --primary-font-family:${sans};--ha-card-border-radius:14px;
  /* Home Assistant's default dark theme, for the parts of the card that follow the dashboard theme */
  --primary-color:#03a9f4;--primary-background-color:#111111;--secondary-background-color:#202020;--card-background-color:#1c1c1c;
  --primary-text-color:#e1e1e1;--secondary-text-color:#9b9b9b;--divider-color:rgba(225,225,225,.12);color-scheme:dark}
#stage{position:absolute;inset:0;display:flex;flex-direction:column;padding:${mobile ? '0 8px 8px' : '0 16px 16px'}}
#caption{flex:none;height:${mobile ? 52 : 62}px;display:flex;align-items:center;gap:14px;padding:0 6px;overflow:hidden}
#cap-text{font-size:${mobile ? 18 : 23}px;font-weight:650;letter-spacing:-.015em;color:#f3f5f9;white-space:nowrap;
  transition:opacity .22s ease,transform .22s ease}
#cap-text.out{opacity:0;transform:translateY(7px)}
#cap-step{margin-left:auto;font-size:13px;font-weight:600;letter-spacing:.04em;color:#7d8798;white-space:nowrap;font-variant-numeric:tabular-nums}
#mount{flex:none}
ha-card{display:block;overflow:hidden;border-radius:14px}
spatial-light-color-card{display:block}
#cursor{position:fixed;left:0;top:0;width:26px;height:26px;pointer-events:none;z-index:99999;transform-origin:4px 3px;
  filter:drop-shadow(0 2px 3px rgba(0,0,0,.55));will-change:transform}
#cursor svg{display:block;width:26px;height:26px}
#cursor.finger{width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;background:rgba(255,255,255,.28);
  border:2px solid rgba(255,255,255,.75);filter:none;transform-origin:17px 17px;transition:background .1s,opacity .16s}
#cursor.finger svg{display:none}
#cursor.finger.down{background:rgba(255,255,255,.55)}
#cursor.finger.up{opacity:0}
.ripple{position:fixed;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;pointer-events:none;z-index:99998;
  border:2px solid rgba(255,255,255,.85);animation:ripple .42s cubic-bezier(.2,.7,.3,1) forwards}
@keyframes ripple{from{transform:scale(.25);opacity:.9}to{transform:scale(1);opacity:0}}
#dialog-scrim{position:fixed;inset:0;z-index:9000;background:rgba(0,0,0,.32);display:none;justify-content:center;align-items:flex-start}
#dialog-scrim.open{display:flex}
#dialog{margin-top:64px;width:440px;background:#292a2d;color:#e8eaed;border-radius:10px;box-shadow:0 12px 40px rgba(0,0,0,.6);padding:18px 20px 16px;
  font:13px/1.45 system-ui,"Segoe UI",sans-serif}
#dialog b{display:block;font-weight:600;font-size:14px;margin-bottom:6px}
#dialog .field{margin:12px 0 16px;height:32px;border:2px solid #8ab4f8;border-radius:5px;padding:0 9px;display:flex;align-items:center;font-size:14px;background:#202124}
#dialog .caret{width:1px;height:17px;background:#e8eaed;margin-left:1px}
#dialog .row{display:flex;justify-content:flex-end;gap:8px}
#dialog .btn{min-width:68px;height:32px;border-radius:16px;display:flex;align-items:center;justify-content:center;padding:0 16px;font-weight:500;border:1px solid #5f6368;color:#8ab4f8}
#dialog .btn.ok{background:#8ab4f8;color:#202124;border-color:#8ab4f8}
</style></head><body>
<div id="stage"><div id="caption"><span id="cap-text" class="out"></span><span id="cap-step"></span></div><div id="mount"></div></div>
<div id="dialog-scrim"><div id="dialog"><b id="dialog-title"></b><span id="dialog-msg"></span>
  <div class="field"><span id="dialog-value"></span><span class="caret"></span></div>
  <div class="row"><div class="btn" id="dialog-cancel">Cancel</div><div class="btn ok" id="dialog-ok">OK</div></div></div></div>
<div id="cursor" class="${mobile ? 'finger up' : ''}" hidden><svg viewBox="0 0 24 24"><path d="M4 2.5v17l4.6-4.3 3.1 6.9 2.9-1.3-3.1-6.8H18z" fill="#fff" stroke="#10131a" stroke-width="1.4" stroke-linejoin="round"/></svg></div>
</body></html>`;
}

// Runs in the page: stand-ins for Home Assistant's elements, the simulated Home Assistant, and the stepper
// for CSS animations.
function installPage({ home, cardConfig, mdi, latency, editor }) {
  class HaIcon extends HTMLElement {
    static get observedAttributes() { return ['icon']; }
    connectedCallback() { this._draw(); }
    attributeChangedCallback() { this._draw(); }
    _draw() {
      const name = (this.getAttribute('icon') || this.icon || 'mdi:lightbulb').replace('mdi:', '');
      this.style.display = 'inline-flex';
      this.innerHTML = '<svg viewBox="0 0 24 24" style="width:var(--mdc-icon-size,24px);height:var(--mdc-icon-size,24px);display:block;fill:currentColor"><path d="' + (mdi[name] || mdi.lightbulb) + '"/></svg>';
    }
  }
  customElements.define('ha-icon', HaIcon);
  for (const name of ['ha-card', 'ha-entity-picker', 'ha-picture-upload', 'ha-switch', 'ha-textfield', 'ha-selector'])
    if (!customElements.get(name)) customElements.define(name, class extends HTMLElement {});

  // ---- Simulated Home Assistant ----
  const clampByte = v => Math.max(0, Math.min(255, Math.round(v)));
  const kelvinRgb = k => {
    const t = k / 100;
    return [t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592),
      t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -0.0755148492),
      t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307].map(clampByte);
  };
  const hsRgb = ([h, s]) => {
    s /= 100; const f = n => { const k = (n + h / 60) % 6; return 255 * (1 - s * Math.max(0, Math.min(k, 4 - k, 1))); };
    return [f(5), f(3), f(1)].map(clampByte);
  };
  let states = {};
  const memory = {}; // last "on" appearance of each light, restored by a bare turn_on
  const lightState = (l, on, look) => ({
    entity_id: l.id, state: on ? 'on' : 'off',
    attributes: {
      friendly_name: l.name, icon: l.icon, supported_color_modes: ['color_temp', 'rgb'], supported_features: 44,
      min_color_temp_kelvin: 2000, max_color_temp_kelvin: 6500, effect_list: ['colorloop'],
      brightness: on ? look.brightness : null,
      color_mode: on ? (look.kelvin ? 'color_temp' : 'rgb') : null,
      color_temp_kelvin: on && look.kelvin ? look.kelvin : null,
      rgb_color: on ? (look.kelvin ? kelvinRgb(look.kelvin) : look.rgb) : null,
    },
  });
  const byId = Object.fromEntries(home.lights.map(l => [l.id, l]));
  for (const l of home.lights) {
    memory[l.id] = { brightness: l.brightness || 160, kelvin: l.kelvin, rgb: l.rgb };
    states[l.id] = lightState(l, l.brightness > 0, memory[l.id]);
  }
  for (const s of home.sensors)
    states[s.id] = { entity_id: s.id, state: s.state, attributes: { friendly_name: s.name, device_class: s.device_class } };
  const sceneEntities = {},sceneConfigs = {};
  const addScene = (id, name, entities, configId=id.split('.')[1]) => {
    sceneEntities[id] = entities;
    sceneConfigs[configId]={id:configId,name,entities};
    states = { ...states, [id]: { entity_id: id, state: new Date().toISOString(), attributes: { friendly_name: name, entity_id: Object.keys(entities), id: configId } } };
  };
  for (const s of home.scenes) addScene(s.id, s.name, s.entities);

  const applyLight = (id, data, turnOn) => {
    const l = byId[id];
    if (!l) return;
    const look = { ...memory[id] };
    if (data.brightness != null) look.brightness = clampByte(data.brightness);
    if (data.brightness_pct != null) look.brightness = clampByte(data.brightness_pct * 2.55);
    if (data.rgb_color) { look.rgb = data.rgb_color.map(clampByte); look.kelvin = null; }
    if (data.hs_color) { look.rgb = hsRgb(data.hs_color); look.kelvin = null; }
    if (data.color_temp_kelvin) look.kelvin = Math.round(data.color_temp_kelvin);
    if (data.kelvin) look.kelvin = Math.round(data.kelvin);
    if (turnOn && data.brightness === 0) turnOn = false;
    if (turnOn) memory[id] = look;
    states = { ...states, [id]: lightState(l, turnOn, look) };
  };
  const calls = [];
  const card = document.createElement('spatial-light-color-card');
  const delay = ms => new Promise(r => setTimeout(r, ms));
  let editorEl = null;
  const publish = () => { const hass = { ...hassBase, states }; card.hass = hass; if (editorEl) editorEl.hass = hass; };
  const hassBase = {
    user: { is_admin: true, name: 'Demo' }, devices: {}, floors: {},
    // The entity and area registries are only filled for the visual editor (its setup wizard groups lights by area).
    entities: !editor ? {} : Object.fromEntries(home.lights.filter(l => l.area).map(l => [l.id, { entity_id: l.id, area_id: l.area, platform: 'hue' }])),
    areas: !editor ? {} : Object.fromEntries([...new Set(home.lights.map(l => l.area).filter(Boolean))].map(a => [a, { area_id: a, name: a.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()) }])),
    language: 'en', locale: { language: 'en' }, themes: { darkMode: true }, config: { state: 'RUNNING' },
    localize: () => '', formatEntityState: s => s.state,
    callWS: async () => [],
    connection: { subscribeMessage: async () => () => {}, subscribeEvents: async () => () => {} },
    callService: async (domain, service, data = {}, target) => {
      calls.push({ at: Date.now(), domain, service, data });
      await delay(latency);
      const ids = [].concat(data.entity_id ?? target?.entity_id ?? []);
      if (domain === 'light' || domain === 'homeassistant') {
        for (const id of ids) {
          const on = service === 'toggle' ? states[id]?.state !== 'on' : service !== 'turn_off';
          applyLight(id, data, on);
        }
      } else if (domain === 'scene' && service === 'turn_on') {
        for (const id of ids) for (const [light, st] of Object.entries(sceneEntities[id] || {})) applyLight(light, st, st.state !== 'off');
      } else if (domain === 'scene' && service === 'apply') {
        for (const [light, st] of Object.entries(data.entities || {})) applyLight(light, st, st.state !== 'off');
      }
      publish();
    },
    callApi: async (method, apiPath, data) => {
      calls.push({ at: Date.now(), api: method + ' ' + apiPath, data });
      await delay(latency);
      if (method === 'GET' && apiPath.startsWith('config/scene/config/')) {
        return sceneConfigs[decodeURIComponent(apiPath.split('/').at(-1))]||{};
      }
      if (method === 'POST' && apiPath.startsWith('config/scene/config/')) {
        const slug = data.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
        addScene('scene.' + slug, data.name, data.entities, data.id);
        publish();
        return { result: 'ok' };
      }
      return {};
    },
  };
  card.setConfig(cardConfig);
  document.getElementById('mount').append(card);
  if (editor) {
    // The card's visual editor, as Home Assistant hosts it: it gets hass and the config, and reports changes.
    editorEl = document.createElement('spatial-light-color-card-editor');
    editorEl.style.cssText = 'position:fixed;left:-3000px;top:0;width:520px';
    document.body.append(editorEl);
    editorEl.addEventListener('config-changed', e => { card.setConfig(e.detail.config); editorEl.setConfig(e.detail.config); publish(); });
  }
  publish();
  if (editorEl) editorEl.setConfig(cardConfig);

  window.demo = {
    card, calls, editor: editorEl,
    states: () => states,
    selected: () => [...card._selectedLights].sort(),
    // A change that comes from outside the card (a door contact, a wall switch).
    external(id, state, attributes) {
      const old = states[id];
      states = { ...states, [id]: { ...old, state, attributes: { ...old.attributes, ...attributes } } };
      publish();
    },
    externalLight(id, data, on = true) { applyLight(id, data, on); publish(); },
    // The value window.prompt returns next (the browser's own dialog cannot be captured; the stage draws a stand-in).
    promptAnswer: null,
  };
  window.prompt = () => window.demo.promptAnswer;
  window.alert = () => {};
  window.confirm = () => true;

  // ---- CSS animation stepper ----
  const elapsed = new WeakMap();
  const roots = () => {
    const out = [document];
    const walk = node => { for (const el of node.querySelectorAll('*')) if (el.shadowRoot) { out.push(el.shadowRoot); walk(el.shadowRoot); } };
    walk(document);
    return out;
  };
  window.demo.stepAnimations = dt => {
    const seen = new Set();
    for (const root of roots()) for (const a of root.getAnimations()) {
      if (seen.has(a)) continue;
      seen.add(a);
      if (a.playState === 'finished' || a.playState === 'idle') continue;
      let t = elapsed.get(a);
      if (t == null) { a.pause(); t = -dt / 2; }
      t += dt;
      elapsed.set(a, t);
      const end = a.effect?.getComputedTiming().endTime;
      if (Number.isFinite(end) && t >= end) a.finish(); else a.currentTime = Math.max(0, t);
    }
  };
}

// Thrown when a recording limited to a frame range has captured its last frame.
class StopRecording extends Error {}

async function openStage(options) {
  const {
    home, width = 960, height = 770, dpr = 2, fps = 25, mobile = false, range = null,
    cardConfig = home.cardConfig, background = '#0a0c11', latency = 45, editor = false,
    font = process.env.DEMO_FONT || null,
  } = options;
  const { chromium } = playwright();
  const browser = await chromium.launch({
    headless: true,
    args: ['--disable-dev-shm-usage', '--font-render-hinting=none', '--hide-scrollbars'],
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  });
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, hasTouch: mobile, isMobile: mobile, colorScheme: 'dark' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const warnings = [];
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); else if (m.type() === 'warning') warnings.push(m.text()); });
  await page.clock.install({ time: new Date('2026-01-15T20:30:00') });
  await page.setContent(pageHtml({ width, mobile, font: font && fs.existsSync(font) ? font : null, background }));
  await page.addScriptTag({ path: CARD });
  await page.evaluate(installPage, { home: { lights: home.lights, sensors: home.sensors, scenes: home.scenes }, cardConfig, mdi: MDI, latency, editor });
  await page.clock.pauseAt(new Date('2026-01-15T20:30:01'));
  const cdp = await context.newCDPSession(page);
  const touch = mobile ? cdp : null;

  const dt = 1000 / fps;
  let frames = 0, clockDebt = 0, sink = null, cursor = { x: width * 0.72, y: height * 0.5 }, pressed = false;

  const stage = {
    page, browser, errors, warnings, fps, width, height, mobile,
    get frames() { return frames; },
    get seconds() { return frames / fps; },
    get cursor() { return { ...cursor }; },

    // ---- Output ----
    // Frames are piped as PNG into ffmpeg, which writes a visually lossless master video.
    record(file) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const ff = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', '-',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '8', '-pix_fmt', 'yuv444p', '-threads', '4', file], { stdio: ['pipe', 'inherit', 'inherit'] });
      const done = new Promise((resolve, reject) => ff.on('close', code => code ? reject(Error('ffmpeg exited with ' + code)) : resolve()));
      sink = { write: buf => new Promise(r => ff.stdin.write(buf, r)), end: () => { ff.stdin.end(); return done; } };
    },
    async finish() { if (sink) await sink.end(); sink = null; await browser.close(); },

    // ---- Time ----
    async tick() {
      clockDebt += dt;
      const whole = Math.floor(clockDebt);
      clockDebt -= whole;
      await page.clock.runFor(whole);
      await page.evaluate(ms => window.demo.stepAnimations(ms), dt);
    },
    async frame(count = 1) {
      for (let i = 0; i < count; i++) {
        await stage.tick();
        if (range && frames >= range[1]) throw new StopRecording();
        if (sink && (!range || frames >= range[0])) {
          const shot = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, clip: { x: 0, y: 0, width, height, scale: dpr } });
          await sink.write(Buffer.from(shot.data, 'base64'));
        }
        frames++;
      }
    },
    async wait(ms) { await stage.frame(Math.max(1, Math.round(ms / dt))); },
    // Advance the clock without capturing (set-up before the first frame).
    async settle(ms = 600) { for (let t = 0; t < ms; t += dt) await stage.tick(); },
    async still(file) { await page.screenshot({ path: file, animations: 'allow' }); },

    // ---- Captions ----
    async caption(text, step = '') {
      const shown = await page.evaluate(() => document.getElementById('cap-text').textContent);
      if (shown && shown !== text) {
        await page.evaluate(() => document.getElementById('cap-text').classList.add('out'));
        await stage.wait(180);
      }
      await page.evaluate(([text, step]) => {
        const el = document.getElementById('cap-text');
        el.textContent = text; el.classList.toggle('out', !text);
        document.getElementById('cap-step').textContent = step;
      }, [text, step]);
    },
    async captionNow(text, step = '') {
      await page.evaluate(([text, step]) => {
        const el = document.getElementById('cap-text');
        el.style.transition = 'none'; el.textContent = text; el.classList.toggle('out', !text);
        document.getElementById('cap-step').textContent = step;
        void el.offsetWidth; el.style.transition = '';
      }, [text, step]);
    },

    // ---- Pointer ----
    async _place(x, y) {
      cursor = { x, y };
      await page.evaluate(([x, y, k]) => { const c = document.getElementById('cursor'); c.hidden = false; c.style.transform = 'translate(' + (x - 4) + 'px,' + (y - 3) + 'px) scale(' + k + ')'; }, [x, y, pressed ? 0.88 : 1]);
    },
    async _placeFinger(x, y) {
      cursor = { x, y };
      await page.evaluate(([x, y, k]) => { const c = document.getElementById('cursor'); c.hidden = false; c.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + k + ')'; }, [x, y, pressed ? 0.86 : 1]);
    },
    async showCursorAt(x, y) { if (mobile) await stage._placeFinger(x, y); else { await page.mouse.move(x, y); await stage._place(x, y); } },
    // Move along a gently curved path with ease-in-out timing; duration follows distance unless given.
    async moveTo(x, y, ms) {
      const from = cursor, dist = Math.hypot(x - from.x, y - from.y);
      if (dist < 1) return;
      const duration = ms ?? Math.min(820, 240 + dist * 0.95);
      const n = Math.max(2, Math.round(duration / dt));
      const bend = pressed ? 0 : Math.min(26, dist * 0.07), nx = -(y - from.y) / dist, ny = (x - from.x) / dist;
      for (let i = 1; i <= n; i++) {
        const t = i / n, e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2, arc = Math.sin(Math.PI * e) * bend;
        await stage._pointerMove(from.x + (x - from.x) * e + nx * arc, from.y + (y - from.y) * e + ny * arc);
        await stage.frame();
      }
    },
    async _pointerMove(x, y) {
      if (mobile) {
        if (pressed) await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y, id: 1 }] });
        await stage._placeFinger(x, y);
      } else { await page.mouse.move(x, y); await stage._place(x, y); }
    },
    async down() {
      pressed = true;
      if (mobile) {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cursor.x, y: cursor.y, id: 1 }] });
        await page.evaluate(() => { const c = document.getElementById('cursor'); c.classList.remove('up'); c.classList.add('down'); });
        await stage._placeFinger(cursor.x, cursor.y);
      } else {
        await page.mouse.down();
        await page.evaluate(([x, y]) => {
          const r = document.createElement('div'); r.className = 'ripple'; r.style.left = x + 'px'; r.style.top = y + 'px';
          document.body.append(r); r.addEventListener('animationend', () => r.remove());
        }, [cursor.x, cursor.y]);
        await stage._place(cursor.x, cursor.y);
      }
    },
    async up() {
      pressed = false;
      if (mobile) {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await page.evaluate(() => { const c = document.getElementById('cursor'); c.classList.remove('down'); });
        await stage._placeFinger(cursor.x, cursor.y);
      } else {
        await page.mouse.up();
        await stage._place(cursor.x, cursor.y);
      }
    },
    async liftFinger() { if (mobile) await page.evaluate(() => document.getElementById('cursor').classList.add('up')); },
    async click(x, y, { ms, hold = 70, after = 260 } = {}) {
      if (mobile) await stage._placeFinger(x, y); else await stage.moveTo(x, y, ms);
      await stage.wait(mobile ? 60 : 90);
      await stage.down(); await stage.wait(hold); await stage.up();
      await stage.wait(after);
      if (mobile) await stage.liftFinger();
    },
    // The look of a click without sending one (used where the real click opens a browser dialog).
    async pressVisual(x, y, { ms } = {}) {
      await stage.moveTo(x, y, ms);
      await stage.wait(90);
      await page.evaluate(([x, y]) => {
        const r = document.createElement('div'); r.className = 'ripple'; r.style.left = x + 'px'; r.style.top = y + 'px';
        document.body.append(r); r.addEventListener('animationend', () => r.remove());
      }, [x, y]);
      pressed = true; await stage._place(x, y); await stage.wait(70);
      pressed = false; await stage._place(x, y);
    },
    // Drag through a list of points. `hold` keeps the pointer still after pressing (hold-to-lasso).
    async drag(points, { ms = 900, hold = 0, approach, release = 120 } = {}) {
      const [first, ...rest] = points;
      if (mobile) await stage._placeFinger(...first); else await stage.moveTo(first[0], first[1], approach);
      await stage.wait(90);
      await stage.down();
      await stage.wait(hold || 60);
      const lengths = rest.map((p, i) => Math.hypot(p[0] - points[i][0], p[1] - points[i][1]));
      const total = lengths.reduce((a, b) => a + b, 0) || 1, n = Math.max(2, Math.round(ms / dt));
      for (let i = 1; i <= n; i++) {
        const t = i / n, e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
        let d = e * total, k = 0;
        while (k < lengths.length - 1 && d > lengths[k]) d -= lengths[k++];
        const a = points[k], b = points[k + 1], f = lengths[k] ? Math.min(1, d / lengths[k]) : 1;
        await stage._pointerMove(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f);
        await stage.frame();
      }
      await stage.wait(release);
      await stage.up();
      if (mobile) { await stage.wait(160); await stage.liftFinger(); }
    },

    // ---- Lookups ----
    // Bounding box of an element inside the card's shadow root.
    async box(selector, host = 'card') {
      const b = await page.evaluate(([sel, host]) => {
        const el = window.demo[host].shadowRoot.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return r.width && r.height ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
      }, [selector, host]);
      if (!b) throw Error('Not visible in the ' + host + ': ' + selector);
      return { ...b, cx: b.x + b.w / 2, cy: b.y + b.h / 2 };
    },
    async has(selector, host = 'card') { return page.evaluate(([sel, host]) => !!window.demo[host].shadowRoot.querySelector(sel), [selector, host]); },
    // Plan units -> page pixels.
    async at(px, py) { const c = await stage.box('#canvas'); return [c.x + c.w * px / home.W, c.y + c.h * py / home.H]; },
    async light(id) { const b = await stage.box('.light[data-entity="light.' + id + '"]'); return [b.cx, b.cy]; },
    selected: () => page.evaluate(() => window.demo.selected()),
    calls: () => page.evaluate(() => window.demo.calls),
    external: (id, state, attributes = {}) => page.evaluate(([id, state, attributes]) => window.demo.external(id, state, attributes), [id, state, attributes]),
    externalLight: (id, data, on = true) => page.evaluate(([id, data, on]) => window.demo.externalLight(id, data, on), [id, data, on]),

    // ---- Stand-in for the browser's prompt dialog ----
    async promptDialog({ title, message, value, typed }) {
      await page.evaluate(([title, message]) => {
        document.getElementById('dialog-title').textContent = title;
        document.getElementById('dialog-msg').textContent = message;
        document.getElementById('dialog-value').textContent = '';
        document.getElementById('dialog-scrim').classList.add('open');
      }, [title, message]);
      await stage.wait(320);
      for (let i = 1; i <= value.length; i++) {
        await page.evaluate(v => { document.getElementById('dialog-value').textContent = v; }, value.slice(0, i));
        await stage.wait(i === value.length ? 260 : 62);
      }
      if (typed) await typed();
      const ok = await page.evaluate(() => { const r = document.getElementById('dialog-ok').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
      await stage.moveTo(ok[0], ok[1]);
      await stage.wait(80);
      await page.evaluate(([x, y]) => {
        const r = document.createElement('div'); r.className = 'ripple'; r.style.left = x + 'px'; r.style.top = y + 'px';
        document.body.append(r); r.addEventListener('animationend', () => r.remove());
      }, ok);
      await stage.wait(110);
      await page.evaluate(() => document.getElementById('dialog-scrim').classList.remove('open'));
    },
  };
  await stage.settle(500);
  return stage;
}

module.exports = { openStage, StopRecording };
