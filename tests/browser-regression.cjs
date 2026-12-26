// Real Chromium interaction regressions; run with node --test tests/browser-regression.cjs
// Install the optional browser-test dependency: npm install --no-save --no-package-lock playwright@1.56.1
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {chromium}=require('playwright');
let browser;
before(async()=>{browser=await chromium.launch({headless:true,args:['--enable-unsafe-swiftshader'],...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});});
after(async()=>{await browser?.close();});

async function fixture(t,options={}){
  const context=await browser.newContext({viewport:{width:900,height:850},...options});
  t.after(()=>context.close());
  const page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.setContent('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0;font:16px Arial}ha-card,spatial-light-color-card,spatial-light-color-card-editor{display:block}</style><main></main>');
  await page.evaluate(()=>{
    for(const name of ['ha-card','ha-icon','ha-entity-picker','ha-picture-upload','ha-switch']){
      if(!customElements.get(name))customElements.define(name,class extends HTMLElement{});
    }
    window.calls=[];
    window.apiCalls=[];
    window.moreInfo=[];
    window.notifications=[];
    window.configEvents=[];
    window.makeHass=(ids=['light.a','light.b','light.c'])=>{
      const states=Object.fromEntries(ids.map((id,i)=>[id,{
        entity_id:id,state:i===2?'off':'on',attributes:{friendly_name:id,brightness:i===0?64:128,color_mode:'rgb',rgb_color:[255,180,100],supported_color_modes:['rgb'],supported_features:8}
      }]));
      return {states,entities:{},devices:{},areas:{},user:{is_admin:true},themes:{},
        localize:()=>'',callWS:async()=>[],callService:async(...args)=>window.calls.push(args),
        callApi:async(...args)=>{
          window.apiCalls.push(args);
          if(args[0]==='GET'){
            const id=args[1].split('/').at(-1),stored=window.sceneConfigs?.[id];
            if(!stored)throw Error('No editable scene config');
            return stored;
          }
          return {result:'ok'};
        }};
    };
    window.addEventListener('hass-more-info',e=>window.moreInfo.push(e.detail.entityId));
    window.addEventListener('hass-notification',e=>window.notifications.push(e.detail.message));
    window.addEventListener('config-changed',e=>window.configEvents.push(e.detail.config));
  });
  await page.addScriptTag({path:resolve(__dirname,'../hass-spatial-lights-card.js')});
  return {page,errors};
}

async function mountCard(page,config={}){
  await page.evaluate(config=>{
    const ids=config.entities||['light.a','light.b','light.c'];
    const card=document.createElement('spatial-light-color-card');
    card.setConfig({entities:ids,positions:{'light.a':{x:20,y:30},'light.b':{x:50,y:30},'light.c':{x:80,y:30}},canvas_height:440,light_size:42,controls_below:true,show_multi_select:true,show_save_scene:true,relative_brightness:true,light_single_tap:false,...config});
    document.querySelector('main').append(card);
    card.hass=window.makeHass(ids);
    window.card=card;
  },config);
  await page.locator('spatial-light-color-card #canvas').waitFor();
}
const selection=page=>page.evaluate(()=>[...window.card._selectedLights].sort());
async function selected(page,ids){
  await page.waitForFunction(ids=>JSON.stringify([...window.card._selectedLights].sort())===JSON.stringify(ids),ids);
  assert.deepEqual(await selection(page),ids);
}
const light=(page,id)=>page.locator('spatial-light-color-card .light[data-entity="'+id+'"]');

test('touch multi-select toggles membership with single taps, keeps long-press more-info and saves only selected lights',async t=>{
  const {page,errors}=await fixture(t,{viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await mountCard(page);
  await page.locator('#multiSelectToggle').tap();
  await light(page,'light.a').tap();await selected(page,['light.a']);
  await light(page,'light.b').tap();await selected(page,['light.a','light.b']);
  assert.equal(await page.locator('#brightnessSlider').inputValue(),'128');
  assert.equal(await page.locator('.relative-brightness-note').count(),0);
  assert.match(await page.locator('#brightnessSlider').getAttribute('title'),/brightest/i);
  assert.match(await page.locator('#brightnessSlider').getAttribute('aria-description'),/brightest/i);
  assert.equal(await page.evaluate(()=>window.notifications.length),0);
  await light(page,'light.a').tap();await selected(page,['light.b']);
  assert.equal(await page.locator('#brightnessSlider').getAttribute('title'),null);
  // Selecting again must not interpret the tap pair as a power toggle.
  await light(page,'light.a').tap();await selected(page,['light.a','light.b']);
  assert.equal(await page.evaluate(()=>window.calls.length),0);
  const box=await light(page,'light.b').boundingBox();
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.x+box.width/2,y:box.y+box.height/2}]});
  await page.waitForFunction(()=>window.moreInfo.includes('light.b'));
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await selected(page,['light.a','light.b']);
  // The mock has no real HA more-info overlay; send its close event.
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('hass-more-info',{detail:{entityId:null}})));
  await page.locator('[data-save-light-scene]').tap();
  await page.locator('#sceneName').fill('Evening');
  await page.locator('[data-scene-confirm]').tap();
  await page.waitForFunction(()=>window.apiCalls.length===1);
  const [method,path,data]=await page.evaluate(()=>window.apiCalls[0]);
  assert.equal(method,'POST');assert.match(path,/^config\/scene\/config\/[a-z0-9]+$/);
  assert.equal(data.name,'Evening');
  assert.deepEqual(Object.keys(data.entities).sort(),['light.a','light.b']);
  assert.deepEqual(errors,[]);
});

test('geometry editor supports guided placement, native flash, modal keyboard undo/redo, zoom and apply',async t=>{
  const {page,errors}=await fixture(t);
  await page.evaluate(()=>{
    const editor=document.createElement('spatial-light-color-card-editor');
    editor._haElementsLoaded=true;
    editor.setConfig({entities:['light.a','light.b'],positions:{},aspect_ratio:'2:1'});
    editor.hass=window.makeHass();
    document.querySelector('main').append(editor);
    // Simulate an existing outer editor history entry so the modal must
    // explicitly bypass the outer capture-phase keyboard listener.
    editor._positionHistory=[{}];
    window.outerUndo=0;editor._undoPositions=()=>window.outerUndo++;
    window.editor=editor;
    editor._openGeometryEditor('place');
  });
  const modal=page.locator('.geometry-editor-dialog');
  await modal.waitFor();
  const progress=modal.locator('#gePlacementProgress');
  assert.equal(await progress.innerText(),'0 / 2 placed');
  assert.equal(await modal.locator('#gePlacementSelect').inputValue(),'light.a');
  await modal.locator('#geIdentify').click();
  assert.deepEqual(await page.evaluate(()=>window.calls),[['light','turn_on',{entity_id:'light.a',flash:'short'}]]);
  const svg=modal.locator('.geometry-hit');
  let box=await svg.boundingBox();
  await page.mouse.click(box.x+box.width*.25,box.y+box.height*.25);
  assert.equal(await progress.innerText(),'1 / 2 placed');
  assert.equal(await modal.locator('#gePlacementSelect').inputValue(),'light.b');
  await modal.locator('[data-ge-action="undo"]').focus();
  await page.keyboard.press('Control+z');
  assert.equal(await progress.innerText(),'0 / 2 placed');
  assert.equal(await page.evaluate(()=>window.outerUndo),0);
  await modal.locator('[data-ge-action="redo"]').focus();
  await page.keyboard.press('Control+Shift+Z');
  assert.equal(await progress.innerText(),'1 / 2 placed');
  await modal.locator('[data-ge-action="zoom-in"]').click();
  assert.match(await modal.locator('[data-ge-action="fit"]').innerText(),/125%/);
  await modal.locator('[data-ge-action="fit"]').click();
  assert.equal(await modal.locator('[data-ge-action="fit"]').innerText(),'Fit');
  box=await svg.boundingBox();
  await page.mouse.click(box.x+box.width*.75,box.y+box.height*.7);
  assert.equal(await progress.innerText(),'2 / 2 placed');
  await modal.locator('[data-ge-action="apply"]').click();
  await modal.waitFor({state:'detached'});
  const config=await page.evaluate(()=>window.configEvents.at(-1));
  assert.deepEqual(config.entities,['light.a','light.b']);
  assert.ok(Math.abs(config.positions['light.a'].x-25)<2);
  assert.ok(Math.abs(config.positions['light.b'].x-75)<2);
  assert.ok(!JSON.stringify(config).includes('placementPending'));
  assert.deepEqual(errors,[]);
});

test('large plan keeps floating controls bounded when viewport shrinks',async t=>{
  const {page,errors}=await fixture(t);
  const ids=Array.from({length:50},(_,i)=>'light.fixture_'+i);
  const positions=Object.fromEntries(ids.map((id,i)=>[id,{x:8+(i%10)*9.3,y:20+Math.floor(i/10)*16}]));
  await mountCard(page,{entities:ids,positions,controls_below:false,floating_controls_auto_place:true,light_size:28});
  assert.equal(await page.locator('spatial-light-color-card .light').count(),50);
  await light(page,ids[0]).click();await selected(page,[ids[0]]);
  const panel=page.locator('#controlsFloating');
  await panel.waitFor();
  const bounded=()=>page.waitForFunction(()=>{
    const r=window.card.shadowRoot.querySelector('#controlsFloating').getBoundingClientRect();
    const c=window.card.shadowRoot.querySelector('#canvas').getBoundingClientRect();
    return r.width>0&&r.left>=c.left-2&&r.top>=c.top-2&&r.right<=c.right+2&&r.bottom<=c.bottom+2;
  });
  await bounded();
  await page.setViewportSize({width:480,height:850});
  await bounded();
  assert.deepEqual(await selection(page),[ids[0]]);
  assert.deepEqual(errors,[]);
});

test('replacing an existing plan through the setup wizard is transactional until geometry Apply',async t=>{
  const {page,errors}=await fixture(t);
  await page.evaluate(()=>{
    const editor=document.createElement('spatial-light-color-card-editor');
    editor._haElementsLoaded=true;
    editor.setConfig({entities:['light.a'],positions:{'light.a':{x:22,y:33}},title:'Existing layout'});
    editor.hass=window.makeHass();
    document.querySelector('main').append(editor);
    window.editor=editor;
  });
  const setup=page.locator('.setup-dialog'),modal=page.locator('.geometry-editor-dialog');
  const openDraw=async()=>{
    // The button may be inside a collapsed visual-editor section; invoke
    // the same entry point, then exercise the real wizard controls.
    await page.evaluate(()=>window.editor._openSetupWizard());
    await setup.locator('[data-setup-mode="draw"]').click();
    await setup.locator('#setupApply').click();
    await setup.locator('#setupAll').check();
    await setup.locator('#setupApply').click();
    page.once('dialog',d=>d.accept());
    await setup.locator('#setupApply').click();
    await modal.waitFor();
  };
  const original=await page.evaluate(()=>JSON.stringify(window.editor._config));
  await openDraw();
  assert.equal(await page.evaluate(()=>JSON.stringify(window.editor._config)),original);
  assert.equal(await page.evaluate(()=>window.configEvents.length),0);
  await modal.locator('[data-ge-action="cancel"]').click();
  await modal.waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>JSON.stringify(window.editor._config)),original);
  await openDraw();
  page.once('dialog',d=>d.accept()); // accept approximate positions
  await modal.locator('[data-ge-action="apply"]').click();
  await modal.waitFor({state:'detached'});
  const config=await page.evaluate(()=>window.configEvents.at(-1));
  assert.equal(config.title,'Existing layout');
  assert.deepEqual(config.entities,['light.a','light.b','light.c']);
  assert.equal(await page.evaluate(()=>window.configEvents.length),1);
  assert.deepEqual(errors,[]);
});

test('shared worker renders actual pixels, coalesces updates and falls back to CPU if unavailable',async t=>{
  const {page,errors}=await fixture(t);
  await mountCard(page,{glow_renderer:'shared',shared_field_backend:'worker',shared_field_resolution:256,glow:{enabled:true,shape:'round',width:'22%',length:'22%'},shared_field_adaptive:false});
  await page.waitForFunction(()=>window.card._sharedFieldActiveBackend==='worker');
  await page.evaluate(()=>{
    const c=window.card;
    for(let i=0;i<15;i++){
      const h=c._hass,st=h.states['light.a'];
      c.hass={...h,states:{...h.states,'light.a':{...st,attributes:{...st.attributes,rgb_color:[i*17,90,230]}}}};
    }
  });
  await page.waitForFunction(()=>{const c=window.card;return !c._sharedWorkerFlight&&!c._sharedWorkerPending&&c._hassVisualRaf==null&&c._sharedFieldRaf==null&&c._sharedFieldLastKey===c._sharedWorkerRequestKey;});
  const result=await page.evaluate(()=>{
    const c=window.card,canvas=c.shadowRoot.querySelector('.shared-light-field'),ctx=canvas.getContext('2d'),a=Array.from(ctx.getImageData(0,0,canvas.width,canvas.height).data);
    c._failSharedWorker('simulated CSP restriction');
    return a;
  });
  assert.ok(result.some(v=>v>0));
  await page.waitForFunction(()=>window.card._sharedFieldActiveBackend==='cpu');
  const cpu=await page.evaluate(()=>{const canvas=window.card.shadowRoot.querySelector('.shared-light-field');return Array.from(canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data);});
  assert.deepEqual(cpu,result);
  assert.deepEqual(errors,[]);
});

test('WebGL renders the shared field within 2 premultiplied color levels of CPU and recovers from context loss',async t=>{
  const {page,errors}=await fixture(t);
  const capable=await page.evaluate(()=>{
    const gl=document.createElement('canvas').getContext('webgl2');
    const supported=!!(gl?.getExtension('EXT_color_buffer_float')&&gl.getExtension('EXT_float_blend'));
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return supported;
  });
  await mountCard(page,{glow_renderer:'shared',shared_field_backend:'webgl',shared_field_resolution:192,shared_field_adaptive:false,glow:{enabled:true,shape:'round',width:'34%',length:'34%',intensity:.9},glow_walls:[{x1:37,y1:0,x2:37,y2:100}]});
  await page.waitForFunction(()=>['webgl','cpu'].includes(window.card._sharedFieldActiveBackend));
  const gpu=await page.evaluate(()=>{
    const c=window.card,g=c._sharedGPU;
    if(!g)return {supported:false};
    const {gl,cols,rows}=g,pixels=new Uint8Array(cols*rows*4);
    gl.readPixels(0,0,cols,rows,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    const out=new Uint8Array(pixels.length);
    for(let y=0;y<rows;y++)out.set(pixels.subarray((rows-1-y)*cols*4,(rows-y)*cols*4),y*cols*4);
    // Exercise the actual context-loss listener.
    gl.getExtension('WEBGL_lose_context').loseContext();
    return {supported:true,cols,rows,pixels:Array.from(out)};
  });
  if(!gpu.supported){
    assert.equal(capable,false,'WebGL float blending is supported but the renderer unexpectedly fell back');
    assert.equal(await page.evaluate(()=>window.card._sharedFieldActiveBackend),'cpu');
    t.diagnostic('Float WebGL unavailable on this browser; CPU fallback verified instead.');
    return;
  }
  await page.waitForFunction(()=>window.card._sharedFieldActiveBackend==='cpu');
  const cpu=await page.evaluate(()=>{
    const c=window.card;
    return Array.from(c._sharedFieldBuffers.pixels);
  });
  assert.equal(cpu.length,gpu.pixels.length);
  let max=0,lit=0;
  for(let i=0;i<cpu.length;i+=4){
    const a=cpu[i+3],b=gpu.pixels[i+3];max=Math.max(max,Math.abs(a-b));
    if(a>10)lit++;
    for(let k=0;k<3;k++)max=Math.max(max,Math.abs(cpu[i+k]*a/255-gpu.pixels[i+k]*b/255));
  }
  assert.ok(lit>100);
  assert.ok(max<=2,'GPU pixel discrepancy: '+max);
  t.diagnostic('Actual WebGL pixel comparison: max premultiplied channel difference '+max.toFixed(3));
  assert.deepEqual(errors,[]);
});

test('adaptive shared raster returns to full resolution without a final HA update',async t=>{
  const {page,errors}=await fixture(t);
  await mountCard(page,{glow_renderer:'shared',shared_field_backend:'cpu',shared_field_resolution:320,shared_field_adaptive:true,glow:{enabled:true,shape:'round',width:120,length:120}});
  await page.waitForFunction(()=>window.card._sharedFieldBuffers?.cols===320);
  await page.evaluate(()=>{const c=window.card;c._activeSliderGesture='brightness';c._scheduleSharedLightField();});
  await page.waitForFunction(()=>window.card._sharedFieldBuffers?.cols===208);
  await page.evaluate(()=>{window.card._activeSliderGesture=null;});
  await page.waitForFunction(()=>window.card._sharedFieldBuffers?.cols===320);
  assert.deepEqual(errors,[]);
});
test('HA visual updates coalesce without losing intermediate state history or changing the selection',async t=>{
  const {page,errors}=await fixture(t);
  await mountCard(page,{undo:true,undo_external:true,glow_renderer:'shared',glow:{enabled:true,shape:'round',width:100,length:100}});
  await light(page,'light.a').click();await selected(page,['light.a']);
  // Drain hover/resize callbacks from the selection gesture. Keep the
  // pointer over empty space so the selected label set remains stable.
  await page.mouse.move(1,1);
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const stats=await page.evaluate(()=>{
    const c=window.card;let draws=0,measurements=0,history=0;
    const draw=c.updateLights.bind(c),track=c._trackExternalChanges.bind(c);
    const width=Object.getOwnPropertyDescriptor(HTMLElement.prototype,'offsetWidth').get;
    const labels=[...c.shadowRoot.querySelectorAll('.light-label')];
    for(const el of labels)Object.defineProperty(el,'offsetWidth',{configurable:true,get(){measurements++;return width.call(this);}});
    // Positive control: a cold label layout really measures visible labels.
    c._labelLayoutKey=null;c._repositionLabels();
    const coldMeasurements=measurements;measurements=0;
    c._repositionLabels();
    const cachedMeasurements=measurements;measurements=0;
    c.updateLights=(...a)=>{draws++;return draw(...a)};
    c._trackExternalChanges=(...a)=>{history++;return track(...a)};
    for(let i=0;i<20;i++){
      const h=c._hass,s=h.states['light.a'];
      c.hass={...h,states:{...h.states,'light.a':{...s,attributes:{...s.attributes,brightness:i%2?231:40}}}};
    }
    return new Promise(resolve=>requestAnimationFrame(()=>{
      const step=c._lightUndoStack.at(-1);
      resolve({draws,measurements,coldMeasurements,cachedMeasurements,history,brightness:c._hass.states['light.a'].attributes.brightness,before:step?.before?.['light.a']?.brightness,after:step?.after?.['light.a']?.brightness});
    }));
  });
  assert.ok(stats.coldMeasurements>0,'cold layout must measure a visible label');
  assert.equal(stats.cachedMeasurements,0,'cached layout must not measure labels');
  assert.equal(stats.history,20);
  assert.equal(stats.draws,1);
  assert.equal(stats.measurements,0,'brightness-only updates must not repeat expensive label layout');
  assert.equal(stats.brightness,231);
  assert.equal(stats.before,40);
  assert.equal(stats.after,231);
  await selected(page,['light.a']);assert.deepEqual(errors,[]);
});

test('relative brightness keeps both control layouts clean and warns only on the first unequal maximum commit',async t=>{
  for(const controls_below of [true,false]){
    const {page,errors}=await fixture(t);
    await mountCard(page,{controls_below,relative_brightness:true});
    await page.locator('#multiSelectToggle').click();
    await light(page,'light.a').click();await selected(page,['light.a']);
    await light(page,'light.b').click();await selected(page,['light.a','light.b']);
    const slider=page.locator('#brightnessSlider');
    assert.equal(await page.locator('.slider-group > *').count(),2);
    assert.match(await slider.getAttribute('title'),/brightest/i);
    assert.equal(await page.evaluate(()=>window.notifications.length),0);
    const commit=async v=>{
      await slider.evaluate((el,value)=>{el.value=String(value);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));},v);
      await page.waitForFunction(()=>window.card._sliderCommitTimers.brightness===null);
    };
    await commit(200);
    assert.equal(await page.evaluate(()=>window.notifications.length),0);
    await commit(255);
    assert.equal(await page.evaluate(()=>window.notifications.length),1);
    assert.match(await page.evaluate(()=>window.notifications[0]),/100%/);
    await commit(255);
    assert.equal(await page.evaluate(()=>window.notifications.length),1);
    assert.equal(await page.locator('.slider-group > *').count(),2);
    assert.deepEqual(errors,[]);
  }
});

test('new card opens a three-step guided setup automatically, with bulk area selection and review',async t=>{
  const {page,errors}=await fixture(t);
  await page.evaluate(()=>{
    const editor=document.createElement('spatial-light-color-card-editor');
    editor._haElementsLoaded=true;
    editor.setConfig({entities:['light.a'],positions:{},setup_pending:true});
    const h=window.makeHass();
    h.entities={'light.a':{area_id:'kitchen'},'light.b':{device_id:'dev'},'light.c':{area_id:'living'}};
    h.devices={dev:{area_id:'kitchen'}};h.areas={kitchen:{name:'Kitchen'},living:{name:'Living room'}};
    editor.hass=h;document.querySelector('main').append(editor);window.editor=editor;
  });
  const setup=page.locator('.setup-dialog');await setup.waitFor();
  assert.equal(await setup.locator('[data-setup-step="1"]').getAttribute('aria-current'),'step');
  assert.equal(await setup.locator('[data-setup-mode="areas"]').getAttribute('aria-pressed'),'true');
  await setup.locator('#setupApply').click();
  assert.equal(await setup.locator('[data-setup-step="2"]').getAttribute('aria-current'),'step');
  await setup.locator('[data-setup-area-check="1"]').uncheck(); // Living room
  assert.equal(await setup.locator('#setupCount').innerText(),'(2 of 3)');
  await setup.locator('#setupApply').click();
  assert.equal(await setup.locator('[data-setup-step="3"]').getAttribute('aria-current'),'step');
  await setup.locator('#setupPreview svg').waitFor();
  await setup.locator('#setupBack').click();
  assert.equal(await setup.locator('#setupCount').innerText(),'(2 of 3)');
  await setup.locator('#setupApply').click();
  await setup.locator('#setupMultiSelect').check();
  await setup.locator('#setupApply').click();
  await setup.waitFor({state:'detached'});
  const c=await page.evaluate(()=>window.configEvents.at(-1));
  assert.deepEqual(c.entities,['light.a','light.b']);
  assert.equal(c.setup_pending,undefined);assert.equal(c.show_save_scene,true);
  assert.equal(c.undo,true);assert.equal(c.show_multi_select,true);
  assert.equal(c.glow_renderer,'shared');assert.equal(c.floorplan_geometry.areas[0].name,'Kitchen');
  assert.deepEqual(errors,[]);
});
test('scene capture is available by default for admins, independently of matching-scene visibility',async t=>{
  const {page,errors}=await fixture(t);
  await mountCard(page,{show_save_scene:undefined,show_matching_scenes:false});
  await light(page,'light.a').click();await selected(page,['light.a']);
  const save=page.locator('[data-save-light-scene]');await save.waitFor();
  await save.click();
  await page.locator('#sceneName').fill('Single fixture');
  await page.locator('[data-scene-confirm]').click();
  await page.waitForFunction(()=>window.apiCalls.length===1);
  assert.deepEqual(Object.keys(await page.evaluate(()=>window.apiCalls[0][2].entities)),['light.a']);
  await page.waitForFunction(()=>window.notifications.some(s=>s.includes('Saved scene')));
  await page.evaluate(()=>{const c=window.card;c.hass={...c._hass,user:{is_admin:false}};});
  await save.waitFor({state:'detached'});
  assert.deepEqual(errors,[]);
});

test('visual settings expose advanced collections, adaptive options and inherited fixture overrides',async t=>{
  const {page,errors}=await fixture(t);
  await page.evaluate(()=>{
    const e=document.createElement('spatial-light-color-card-editor');e._haElementsLoaded=true;
    e.setConfig({entities:['light.a','light.b','light.c'],positions:{},icon_style:'emoji',temperature_range:[2200,6000],theme:{border_radius:'1rem'},glow:{enabled:true,gradient_stops:[[0,1],[100,0]]},glow_overrides:{'light.a':{width:'20%',enabled:false}},icon_only_overrides:{'light.a':false},adaptive_lighting:{enabled:true,adapt_color:false,transition:3.5},scene_members:{'scene.existing':['light.a']},group_presets:[{name:'Evening',states:{'light.a':{state:'on',brightness:100},'light.b':{state:'off'}}}],selection_zones:[{name:'Living',points:[[10,10],[40,10],[40,40]]}],script_buttons:[{script:'script.demo',data:{delay:2}}]});
    const h=window.makeHass();h.states['scene.existing']={state:'unknown',attributes:{friendly_name:'Existing'}};
    e.hass=h;document.querySelector('main').append(e);window.editor=e;
  });
  const editor=page.locator('spatial-light-color-card-editor'),config=()=>page.evaluate(()=>window.configEvents.at(-1));
  assert.equal(await editor.locator('#cfgIconStyle').inputValue(),'emoji');
  assert.equal(await editor.locator('#cfgTempMin').inputValue(),'2200');
  assert.equal(await editor.locator('#cfgThemeRadius').inputValue(),'1rem');
  assert.equal(await editor.locator('#cfgGlowGradient').inputValue(),'0, 1\n100, 0');
  assert.equal(await editor.locator('#cfgAdaptiveTransition').inputValue(),'3.5');
  const a=editor.locator('.entity-item[data-entity="light.a"]');await a.locator('.entity-main').click();
  assert.equal(await a.locator('[data-inherit-key]').inputValue(),'false');
  assert.equal(await a.locator('[data-glow-field="enabled"]').inputValue(),'false');
  await a.locator('details.advanced-fields summary').click();
  assert.equal(await a.locator('[data-glow-field="width"]').inputValue(),'20%');
  await a.locator('[data-glow-field="width"]').fill('25%');await a.locator('[data-glow-field="width"]').blur();
  assert.equal((await config()).glow_overrides['light.a'].width,'25%');
  await a.locator('[data-glow-field="enabled"]').selectOption('');
  assert.equal((await config()).glow_overrides['light.a'].enabled,undefined);
  await a.locator('[data-inherit-key]').selectOption('');
  assert.equal((await config()).icon_only_overrides,undefined);
  // Open the same modal entry points through their visible settings buttons.
  await editor.locator('#section-presets .section-header').click();
  await editor.locator('[data-edit-collection="group_presets"]').click();
  const dialog=page.locator('.collection-dialog');
  await dialog.locator('[data-field="name"]').fill('Night');
  await dialog.locator('[data-field="brightness"]').first().fill('80');
  await dialog.locator('#collectionApply').click();
  assert.equal((await config()).group_presets[0].name,'Night');
  assert.equal((await config()).group_presets[0].states['light.a'].brightness,80);
  await editor.locator('[data-edit-collection="scene_members"]').click();
  await dialog.locator('#row0').selectOption('light.b');
  await dialog.locator('[data-add-light="row0"]').click();
  await dialog.locator('#collectionApply').click();
  assert.deepEqual((await config()).scene_members['scene.existing'],['light.a','light.b']);
  await editor.locator('#section-interaction .section-header').click();
  await editor.locator('[data-edit-collection="selection_zones"]').click();
  await dialog.locator('[data-field="points"]').fill('0, 0\n30, 0\n30, 30');
  await dialog.locator('#collectionApply').click();
  assert.deepEqual((await config()).selection_zones[0].points,[[0,0],[30,0],[30,30]]);
  assert.deepEqual(errors,[]);
});

test('settings search reveals matching sections and geometry appearance is transactional',async t=>{
  const {page,errors}=await fixture(t);
  await page.evaluate(()=>{
    const e=document.createElement('spatial-light-color-card-editor');e._haElementsLoaded=true;
    e.setConfig({entities:['light.a'],positions:{'light.a':{x:25,y:25}},floorplan_geometry:{width:1000,height:600,skin:'pastel',rotation:0,walls:[],areas:[]}});
    e.hass=window.makeHass();document.querySelector('main').append(e);window.editor=e;
  });
  const e=page.locator('spatial-light-color-card-editor'),search=e.locator('#settingsSearch');
  await search.fill('relative brightness');
  assert.equal(await e.locator('#section-interaction').isVisible(),true);
  assert.equal(await e.locator('#section-interaction').evaluate(el=>el.classList.contains('collapsed')),false);
  assert.equal(await e.locator('#section-entities').isVisible(),false);
  await search.fill('');
  assert.equal(await e.locator('#section-entities').isVisible(),true);
  assert.equal(await e.locator('#section-interaction').evaluate(el=>el.classList.contains('collapsed')),true);
  await e.locator('#quickEditPlan').click();
  const modal=page.locator('.geometry-editor-dialog');
  await modal.locator('summary').filter({hasText:'Plan appearance'}).click();
  await modal.locator('[data-plan-field="skin"]').selectOption('tron');
  await modal.locator('[data-plan-field="rotation"]').selectOption('90');
  assert.equal(await page.evaluate(()=>window.configEvents.length),0);
  await modal.locator('[data-ge-action="apply"]').click();
  const c=await page.evaluate(()=>window.configEvents.at(-1));
  assert.equal(c.floorplan_geometry.skin,'tron');assert.equal(c.floorplan_geometry.rotation,90);
  assert.deepEqual(errors,[]);
});

test('scene tiles read stored palettes, distinguish unknown previews and keep scroll/focus and compact geometry',async t=>{
  const {page,errors}=await fixture(t,{viewport:{width:390,height:850},isMobile:true,hasTouch:true});
  await mountCard(page,{show_matching_scenes:true,show_save_scene:true,show_live_colors:false,controls_below:true});
  await page.evaluate(()=>{
    const c=window.card,h=c._hass,states={...h.states};window.sceneConfigs={};
    for(let i=0;i<12;i++){
      const id='scene.scene_'+i,configId='cfg_'+i;
      states[id]={state:'unknown',attributes:{id:configId,friendly_name:'Scene '+String(i).padStart(2,'0'),entity_id:['light.a','light.b']}};
      window.sceneConfigs[configId]={entities:{'light.a':{state:'on',rgb_color:[220,60,90],brightness:255},'light.b':{state:'on',color_temp_kelvin:2700,brightness:130}}};
    }
    states['scene.vendor']={state:'unknown',attributes:{friendly_name:'Vendor scene',entity_id:['light.a']}};
    c.hass={...h,states};
  });
  await page.locator('#multiSelectToggle').tap();await light(page,'light.a').tap();await light(page,'light.b').tap();await selected(page,['light.a','light.b']);
  const rail=page.locator('.scene-rail'),first=rail.locator('[data-matching-scene="scene.scene_0"]');
  await first.locator('[data-palette-source="Stored scene colors"]').waitFor();
  assert.equal(await first.locator('.scene-band').count(),2);
  assert.equal(await rail.locator('[data-matching-scene="scene.vendor"] .scene-swatch-unavailable').count(),1);
  assert.equal(await page.evaluate(()=>window.calls.length),0,'preview loading must not activate scenes');
  const dims=await rail.evaluate(el=>({w:el.clientWidth,scroll:el.scrollWidth,height:el.clientHeight,outer:el.closest('.controls-below').clientWidth}));
  assert.ok(dims.scroll>dims.w);assert.ok(dims.w<=dims.outer);assert.ok(dims.height<112);
  const stable=await page.evaluate(async()=>{
    const c=window.card,rail=c.shadowRoot.querySelector('.scene-rail'),tile=rail.querySelector('[data-matching-scene="scene.scene_0"]');
    tile.focus();rail.scrollLeft=250;
    const before=rail.scrollLeft,h=c._hass;
    c.hass={...h,states:{...h.states,'light.a':{...h.states['light.a'],attributes:{...h.states['light.a'].attributes,brightness:190}}}};
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    return {same:rail.querySelector('[data-matching-scene="scene.scene_0"]')===tile,focus:c.shadowRoot.activeElement===tile,scroll:rail.scrollLeft,before};
  });
  assert.ok(stable.same);assert.ok(stable.focus);assert.ok(Math.abs(stable.scroll-stable.before)<3);
  assert.deepEqual(errors,[]);
});

test('palette gallery and shuffle preserve individual brightness, off lights and excluded group members',async t=>{
  const {page,errors}=await fixture(t);
  await mountCard(page,{entities:['light.a','light.b','light.c','light.group'],positions:{'light.a':{x:20,y:30},'light.b':{x:50,y:30},'light.c':{x:80,y:30},'light.group':{x:20,y:70}},shuffle_colors:true,group_selection_exclusions:['light.protected'],show_save_scene:false,show_matching_scenes:false});
  await page.evaluate(()=>{
    const c=window.card,h=c._hass,s={...h.states};
    s['light.b']={...s['light.b'],attributes:{...s['light.b'].attributes,rgb_color:[80,110,255]}};
    s['light.protected']={state:'on',attributes:{brightness:180,color_mode:'rgb',rgb_color:[80,255,70],supported_color_modes:['rgb']}};
    s['light.group']={...s['light.group'],attributes:{...s['light.group'].attributes,entity_id:['light.a','light.b','light.c','light.protected']}};
    c.hass={...h,states:s};
  });
  await light(page,'light.group').click();await selected(page,['light.a','light.b','light.c']);
  await page.locator('[data-shuffle-colors]').click();
  await page.waitForFunction(()=>window.calls.length===2);
  const shuffled=await page.evaluate(()=>window.calls);
  assert.deepEqual(shuffled.map(c=>c[2].entity_id).sort(),['light.a','light.b']);
  assert.equal(shuffled.find(c=>c[2].entity_id==='light.a')[2].brightness,64);
  assert.equal(shuffled.find(c=>c[2].entity_id==='light.b')[2].brightness,128);
  await page.locator('[data-open-palettes]').click();
  const gallery=page.locator('.palette-modal');await gallery.waitFor();
  assert.equal(await gallery.locator('[data-color-palette]').count(),8);
  assert.match(await gallery.innerText(),/2 lit color lights/);
  await gallery.locator('[data-color-palette="aurora"]').click();
  await gallery.waitFor({state:'detached'});await page.waitForFunction(()=>window.calls.length>=4);
  const changed=await page.evaluate(()=>window.calls.slice(2));
  assert.deepEqual(changed.flatMap(c=>[].concat(c[2].entity_id)).sort(),['light.a','light.b']);
  assert.equal(changed.find(c=>[].concat(c[2].entity_id).includes('light.a'))[2].brightness,64);
  assert.deepEqual(errors,[]);
});

test('custom scene preview editor persists real color-picker swatches without changing scene states',async t=>{
  const {page,errors}=await fixture(t);
  await page.evaluate(()=>{
    const e=document.createElement('spatial-light-color-card-editor');e._haElementsLoaded=true;
    e.setConfig({entities:['light.a'],positions:{},scene_previews:{'scene.vendor':['#ff0099','#1177ff']}});
    const h=window.makeHass();h.states['scene.vendor']={state:'unknown',attributes:{friendly_name:'Vendor scene'}};
    e.hass=h;document.querySelector('main').append(e);window.editor=e;
  });
  const editor=page.locator('spatial-light-color-card-editor');
  await editor.locator('#section-presets .section-header').click();
  await editor.locator('#editScenePreviews').click();
  const dialog=page.locator('.collection-dialog');await dialog.waitFor();
  assert.equal(await dialog.locator('[data-preview-color="0:0"]').inputValue(),'#ff0099');
  await dialog.locator('[data-preview-color="0:0"]').fill('#66bb88');
  await dialog.locator('#previewApply').click();
  assert.deepEqual(await page.evaluate(()=>window.configEvents.at(-1).scene_previews),{'scene.vendor':['#66bb88','#1177ff']});
  assert.equal(await page.evaluate(()=>window.calls.length),0);
  assert.deepEqual(errors,[]);
});

test('colour wheel and sliders send nothing while dragging: the plan previews, release sends one command',async t=>{
  const {page,errors}=await fixture(t);
  await mountCard(page,{relative_brightness:false});
  await light(page,'light.a').click();await selected(page,['light.a']);
  const dot=()=>page.evaluate(()=>getComputedStyle(window.card.shadowRoot.querySelector('.light[data-entity="light.a"]')).backgroundColor);
  const reported=await dot();
  await page.evaluate(()=>{window.calls.length=0;});

  // Wheel: drag across three points.
  const wheel=await page.locator('#colorWheelMini').boundingBox();
  const cx=wheel.x+wheel.width/2,cy=wheel.y+wheel.height/2,r=wheel.width*.3;
  await page.mouse.move(cx+r,cy);await page.mouse.down();
  const seen=new Set();
  for(const a of [0.6,1.6,2.6,3.6]){
    await page.mouse.move(cx+Math.cos(a)*r,cy+Math.sin(a)*r,{steps:4});
    await page.evaluate(()=>new Promise(requestAnimationFrame));
    seen.add(await dot());
    assert.equal(await page.evaluate(()=>window.calls.length),0,'no command while the wheel is being dragged');
  }
  assert.ok(seen.size>=3&&!seen.has(reported),'the light on the plan follows the pointer');
  await page.mouse.up();
  const calls=await page.evaluate(()=>window.calls.map(c=>[c[0],c[1],Object.keys(c[2]).sort()]));
  assert.deepEqual(calls,[['light','turn_on',['entity_id','rgb_color']]]);
  // Until Home Assistant reports, the plan keeps showing what was asked for.
  const asked=await page.evaluate(()=>window.calls[0][2].rgb_color);
  await page.evaluate(()=>new Promise(requestAnimationFrame));
  assert.equal(await dot(),'rgb('+asked.join(', ')+')');
  assert.equal(await page.evaluate(()=>window.card._gesturePreview.committed),true);
  await page.evaluate(rgb=>{const c=window.card,st=c._hass.states['light.a'];c.hass={...c._hass,states:{...c._hass.states,'light.a':{...st,attributes:{...st.attributes,rgb_color:rgb}}}};},asked);
  assert.equal(await page.evaluate(()=>window.card._gesturePreview),null);

  // Brightness slider: same rule.
  await page.evaluate(()=>{window.calls.length=0;});
  const slider=await page.locator('#brightnessSlider').boundingBox();
  await page.mouse.move(slider.x+slider.width*.8,slider.y+slider.height/2);await page.mouse.down();
  for(const f of [.6,.4,.2])await page.mouse.move(slider.x+slider.width*f,slider.y+slider.height/2,{steps:3});
  assert.equal(await page.evaluate(()=>window.calls.length),0,'no command while the slider is being dragged');
  assert.notEqual(await page.evaluate(()=>window.card._visualState('light.a').attributes.brightness),await page.evaluate(()=>window.card._hass.states['light.a'].attributes.brightness),'the plan shows the slider value');
  await page.mouse.up();
  assert.equal(await page.evaluate(()=>window.calls.length),1);
  assert.ok('brightness' in await page.evaluate(()=>window.calls[0][2]));

  // A cancelled drag leaves no preview behind.
  await page.mouse.move(cx+r,cy);await page.mouse.down();await page.mouse.move(cx,cy+r,{steps:3});
  await page.evaluate(()=>window.card._cancelActiveInteractions());
  assert.equal(await page.evaluate(()=>window.card._gesturePreview),null);
  await page.mouse.up();
  assert.deepEqual(errors,[]);
});

test('scenes can be shown with nothing selected, and a scene saved from the card gets the label and a mark',async t=>{
  const {page,errors}=await fixture(t);
  await mountCard(page,{always_show_scenes:true,show_multi_select:false});
  await page.evaluate(()=>{
    const c=window.card,ws=window.ws=[];
    const scene=(name,ids,id)=>({entity_id:'scene.'+id,state:'2026-01-01T00:00:00+00:00',attributes:{friendly_name:name,entity_id:ids,id}});
    c.hass={...c._hass,states:{...c._hass.states,'scene.evening':scene('Evening',['light.a','light.b'],'evening'),'scene.gone':scene('With a removed light',['light.c','light.removed'],'gone')},
      callWS:async msg=>{ws.push(msg);if(msg.type==='config/label_registry/create')return {label_id:'spatial_lights',name:msg.name};return [];}};
  });
  // Nothing selected and no default entity: the strip stands alone, wheel and sliders stay hidden.
  const tiles=page.locator('.scene-tile');
  await tiles.first().waitFor();
  assert.deepEqual(await tiles.locator('.scene-tile-name').allTextContents(),['Evening','With a removed light']);
  assert.equal(await page.locator('#controlsBelow').evaluate(el=>el.classList.contains('scenes-only')&&getComputedStyle(el).display!=='none'),true);
  assert.equal(await page.locator('#colorWheelMini').isVisible(),false);
  // Pointing at a tile shows its lights on the plan.
  await tiles.first().hover();
  assert.deepEqual(await page.evaluate(()=>[...window.card.shadowRoot.querySelectorAll('.light.preset-highlight')].map(l=>l.dataset.entity).sort()),['light.a','light.b']);
  await tiles.first().click();
  await page.waitForFunction(()=>window.calls.some(c=>c[0]==='scene'&&c[2].entity_id==='scene.evening'));

  // Save a scene for a selection; when its entity appears, it is labelled.
  await light(page,'light.a').click();await selected(page,['light.a']);
  assert.equal(await page.locator('#controlsBelow').evaluate(el=>el.classList.contains('scenes-only')),false);
  await page.locator('[data-save-light-scene]').click();
  await page.locator('#sceneName').fill('Reading');
  await page.locator('[data-scene-confirm]').click();
  await page.waitForFunction(()=>window.apiCalls.some(c=>c[0]==='POST'));
  const configId=await page.evaluate(()=>window.apiCalls.find(c=>c[0]==='POST')[2].id);
  await page.evaluate(id=>{const c=window.card;c.hass={...c._hass,states:{...c._hass.states,'scene.reading':{entity_id:'scene.reading',state:'2026-01-01T00:00:00+00:00',attributes:{friendly_name:'Reading',entity_id:['light.a'],id}}}};},configId);
  await page.waitForFunction(()=>window.ws.some(m=>m.type==='config/entity_registry/update'));
  assert.deepEqual(await page.evaluate(()=>window.ws.filter(m=>m.type!=='config/label_registry/list').map(m=>[m.type,m.name||m.entity_id,m.labels||null])),
    [['config/label_registry/create','Spatial Lights',null],['config/entity_registry/update','scene.reading',['spatial_lights']]]);
  await page.evaluate(()=>{const c=window.card;c.hass={...c._hass,entities:{'scene.reading':{entity_id:'scene.reading',labels:['spatial_lights']}}};});
  const saved=page.locator('[data-matching-scene="scene.reading"]');
  await saved.locator('.scene-saved-mark').waitFor();
  assert.match(await saved.locator('.scene-tile-detail').textContent(),/from this card/);
  assert.equal(await page.locator('[data-matching-scene="scene.evening"] .scene-saved-mark').count(),0);
  assert.deepEqual(errors,[]);
});
