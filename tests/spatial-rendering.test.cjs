const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const src=readFileSync(join(__dirname,'..','hass-spatial-lights-card.js'),'utf8');
const Card=new Function('HTMLElement','customElements','window','console',src+'\nreturn SpatialLightColorCard;')(class {},{get:()=>null,define:()=>{}},{},{info(){},warn(){}});

test('bound swing door changes wall gap and adds the leaf occluder',()=>{
  const plan=Card.normalizeImportedPlan({width:100,height:100,walls:[{x1:0,y1:50,x2:100,y2:50}],
    openings:[{type:'door',entity:'binary_sensor.door',x:50,y:50,length:20,angle:0}]});
  const closed=Card.dynamicOpeningPlan(plan,{'binary_sensor.door':{state:'off'}});
  const open=Card.dynamicOpeningPlan(plan,{'binary_sensor.door':{state:'on'}});
  assert.equal(Card.planShadowWalls(closed).length,1);
  assert.equal(Card.planShadowWalls(open).length,3);
  assert.equal(open.openings[0].dynamicAmount,1);
  assert.equal(Card.doorOpenFraction({...plan.openings[0],invert:true},{'binary_sensor.door':{state:'unavailable'}}),0);
});
test('cover position cuts a proportional sliding-door gap',()=>{
  const plan=Card.normalizeImportedPlan({width:100,height:100,walls:[{x1:0,y1:50,x2:100,y2:50}],
    openings:[{type:'door',motion:'slide',entity:'cover.door',x:50,y:50,length:20,angle:0}]});
  const open=Card.dynamicOpeningPlan(plan,{'cover.door':{state:'open',attributes:{current_position:40}}});
  assert.equal(open.openings[0].dynamicAmount,.4);
  const walls=Card.planShadowWalls(open);
  assert.equal(walls.length,2);
  assert.ok(Math.abs(walls[1].x1-walls[0].x2-8)<1e-8);
});
test('shared field reuses visibility and mixes colors additively',()=>{
  const card=Object.create(Card.prototype);
  card._wallConfigVersion=0;
  const glow=card._normalizeGlowConfig({enabled:true,shape:'round',width:100,length:100});
  const walls=[{x1:50,y1:0,x2:50,y2:100}];
  const mask=card._sharedMask('light.a',25,50,glow,100,100,100,100,100,walls);
  const at=(m,x,y)=>x>=m.x&&x<m.x+m.width&&y>=m.y&&y<m.y+m.height?m.data[(y-m.y)*m.width+x-m.x]:0;
  assert.ok(at(mask,35,50)>0);
  assert.equal(at(mask,60,50),0);
  assert.ok(mask.data.byteLength<100*100*4);
  assert.equal(card._sharedMask('light.a',25,50,glow,100,100,100,100,100,walls),mask);
  card._wallConfigVersion++;
  assert.ok(at(card._sharedMask('light.a',25,50,glow,100,100,100,100,100,[]),60,50)>0);
  const purple=Card.sharedFieldPixel(.8,0,.8);
  assert.equal(purple[0],purple[2]);assert.equal(purple[1],0);assert.ok(purple[3]>0);
  assert.equal(Card.sharedFieldPixel(0,0,0)[3],0);
});
test('floating controls stay hidden and inert through selection',()=>{
  const card=Object.create(Card.prototype),classes=new Map();
  card._config={floating_controls_hide_during_selection:true};
  card._selectedLights=new Set(['light.a']);
  card._els={controlsFloating:{classList:{toggle:(k,v)=>classes.set(k,v)}}};
  card._positionFloatingControls=()=>{};
  card._syncFloatingControls();assert.equal(classes.get('visible'),true);
  card._floatingSelectionPointer=4;card._syncFloatingControls();
  assert.equal(classes.get('visible'),false);assert.equal(card._els.controlsFloating.inert,true);
  card._floatingSelectionPointer=null;card._syncFloatingControls();assert.equal(classes.get('visible'),true);
  card._selectedLights.clear();card._syncFloatingControls();assert.equal(classes.get('visible'),false);
  assert.deepEqual(Card.clampFloatingPosition(200,-3,300,200,140,90),{x:160,y:0});
});
test('native geometry draft conversion, wall snapping and rotated roundtrip',()=>{
  const base={entities:['light.a'],positions:{'light.a':{x:25,y:75}},aspect_ratio:'2:1',glow_walls:[{x1:10,y1:50,x2:90,y2:50}],undo:true};
  const draft=Card.geometryEditorDraft(base);
  assert.equal(draft.plan.width,1000);assert.equal(draft.plan.height,500);
  assert.equal(draft.lights[0].x,250);assert.equal(draft.lights[0].y,375);
  assert.equal(draft.plan.walls.length,1);
  const wall=Card.nearestGeometryWall(draft.plan,500,260,30);assert.equal(wall.y,250);assert.equal(wall.angle,0);
  draft.plan.openings.push({type:'door',motion:'swing',entity:'binary_sensor.door',x:500,y:250,length:80,angle:0});
  const config=Card.geometryEditorConfig(draft,base);
  assert.deepEqual(config.positions['light.a'],{x:25,y:75});assert.equal(config.dynamic_doors,true);assert.equal(config.undo,true);
  const rotated={entities:['light.a'],positions:{'light.a':{x:10,y:20}},floorplan_geometry:{width:1000,height:600,rotation:90}};
  const result=Card.geometryEditorConfig(Card.geometryEditorDraft(rotated),rotated);
  assert.ok(Math.abs(result.positions['light.a'].x-10)<1e-8);
  assert.ok(Math.abs(result.positions['light.a'].y-20)<1e-8);
});
test('group preset, shuffle and matching scenes capture history and route writes through undo service wrapper',async()=>{
  const card=Object.create(Card.prototype),captured=[],calls=[];
  card._config={group_presets:[{name:'Test',states:{'light.a':{state:'off'},'light.b':{state:'on',brightness:40}}}]};
  card._selectedLights=new Set(['light.a','light.b']);
  card._groupPresetAvailable=()=>true;card._captureUndo=(kind,targets)=>captured.push([kind,targets]);card._svc=async(...a)=>calls.push(a);
  card._announceApplied=()=>{};card._announce=()=>{};
  assert.equal(await card._applyGroupPreset(0),true);assert.equal(captured[0][0],'combination');assert.equal(calls.length,2);
  card._getMatchingScenes=()=>[{id:'scene.test',available:true,name:'Scene',members:new Set(['light.a','light.b'])}];
  assert.equal(await card._activateMatchingScene('scene.test'),true);assert.equal(captured[1][0],'scene');assert.equal(calls[2][0],'scene');
  card._makeColorShufflePlan=()=>[{id:'light.a',data:{rgb_color:[0,0,255]}},{id:'light.b',data:{rgb_color:[255,0,0]}}];
  card._getShuffleSlots=()=>[];card._refreshGroupPresets=()=>{};
  assert.equal(await card._shuffleSelectedColors(),true);assert.equal(captured[2][0],'shuffle');assert.equal(calls.length,5);
});


test('hold-lasso is temporary, does not clear on hold, and cannot steal an ongoing drag or scroll',()=>{
  const c=Object.create(Card.prototype);
  c._config={selection_shape:'hold_lasso'};c._lockPositions=true;
  c._selectedLights=new Set(['light.a']);
  c._selectionStart={x:10,y:20};c._selectionPointerId=7;
  c._makeSelectionOverlay=()=>({querySelector:()=>null});
  c.updateLights=()=>{};
  let applied=0;c._selectLightsWhere=()=>applied++;
  assert.equal(c._activateSelectionHold(8),false);
  assert.equal(c._activateSelectionHold(7),true);
  assert.equal(c._holdLassoArmed,true);
  assert.equal(c._selectedLights.has('light.a'),true);
  c._applyMarqueeSelection(null);assert.equal(applied,0);
  c._recordLassoPoint(35,20);c._applyMarqueeSelection(null);assert.equal(applied,0);
  c._recordLassoPoint(35,40);c._applyMarqueeSelection(null);assert.equal(applied,1);
  assert.equal(c._activateSelectionHold(7),false);
  c._selectionBox=null;c._selectionTouchClaim='scroll';
  assert.equal(c._activateSelectionHold(7),false);
  c._selectionTouchClaim=null;c._config.selection_shape='rectangle';
  c._lassoPoints=null;c._holdLassoArmed=false;
  assert.equal(c._activateSelectionHold(7),true);
  assert.equal(c._holdLassoArmed,false);
  assert.equal(c._selectedLights.size,0);
});

test('cropped shared masks reproduce every reference weight and blend exactly',()=>{
  const card=Object.create(Card.prototype);card._wallConfigVersion=1;
  const cols=93,rows=67,cw=465,ch=335;
  const walls=[{x1:40,y1:10,x2:40,y2:80},{x1:10,y1:55,x2:80,y2:55}];
  const at=(m,x,y)=>x>=m.x&&x<m.x+m.width&&y>=m.y&&y<m.y+m.height?m.data[(y-m.y)*m.width+x-m.x]:0;
  const sums=new Float32Array(cols*rows*3),reference=new Float32Array(sums.length);
  for(const [j,shape] of ['round','oval','cone','semicone','beam','spotlight','bar','custom'].entries()){
    const gc=card._normalizeGlowConfig({enabled:true,shape,width:85,length:130,direction:j*29,edge_softness:.2,custom_shape:[[0,1],[90,.5],[180,.8],[270,.6]],gradient_stops:[[0,1],[70,.4],[100,0]]});
    const px=40+j*49,py=55+j*28,length=128,reach=Math.max(gc.width*1.5,length*1.5,1);
    const mask=card._sharedMask('light.'+j,px,py,gc,length,cols,rows,cw,ch,walls);
    const angle=gc.direction*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle);
    for(let y=0;y<rows;y++)for(let x=0;x<cols;x++){
      const cx=(x+.5)*cw/cols,cy=(y+.5)*ch/rows;
      const inside=x>=Math.max(0,Math.floor((px-reach)/(cw/cols)))&&x<=Math.min(cols-1,Math.ceil((px+reach)/(cw/cols)))&&y>=Math.max(0,Math.floor((py-reach)/(ch/rows)))&&y<=Math.min(rows-1,Math.ceil((py+reach)/(ch/rows)));
      const blocked=walls.some(w=>card._isRayBlockedBySegment(px,py,cx,cy,w.x1*cw/100,w.y1*ch/100,w.x2*cw/100,w.y2*ch/100));
      const expected=inside&&!blocked?Math.fround(card._sharedGlowWeight(cx-px,cy-py,gc,length,cos,sin)):0;
      assert.equal(at(mask,x,y),expected);
      const k=(y*cols+x)*3;
      if(expected>0){reference[k]+=.3*expected;reference[k+1]+=.6*expected;reference[k+2]+=.9*expected;}
    }
    Card.accumulateSharedMask(sums,cols,mask,.3,.6,.9);
  }
  assert.deepEqual(sums,reference);
  const pixel=new Uint8ClampedArray(4);
  for(let i=0;i<cols*rows;i++){
    const k=i*3,r=sums[k],g=sums[k+1],b=sums[k+2];
    const encode=v=>{const t=1-Math.exp(-Math.max(0,v));return t<=.0031308?12.92*t:1.055*Math.pow(t,1/2.4)-.055;};
    const c=[encode(r),encode(g),encode(b)],a=Math.max(...c);
    const expected=a>0?[...c.map(v=>Math.round(255*v/a)),Math.round(255*a)]:[0,0,0,0];
    Card.writeSharedFieldPixel(pixel,0,r,g,b);
    assert.deepEqual(Array.from(pixel),expected);
  }
});
test('shared mask cache is byte-bounded even with maximum resolution and many broad lights',()=>{
  const card=Object.create(Card.prototype);card._wallConfigVersion=0;
  const gc=card._normalizeGlowConfig({enabled:true,shape:'round',width:2000,length:2000});
  for(let i=0;i<28;i++)card._sharedMask('light.'+i,320,320,gc,2000,640,640,640,640,[]);
  const bytes=[...card._sharedFieldMasks.values()].reduce((sum,v)=>sum+v.mask.data.byteLength,0);
  assert.ok(bytes<=32*1024*1024);
  assert.ok(card._sharedFieldMasks.size<28);
});

test('incremental dirty illumination is identical to fresh composition for color, geometry, removal and wall changes',()=>{
  const c=Object.create(Card.prototype);c._wallConfigVersion=1;
  const gc=c._normalizeGlowConfig({enabled:true,shape:'round',width:70,length:70});
  const source=(id,px,py,rgb={r:250,g:100,b:80})=>({id,px,py,gc,length:70,rgb,strength:.7});
  const frame={cols:160,rows:100,cw:640,ch:400,version:1,walls:[],sources:[source('a',80,80),source('b',110,90),source('c',560,320)]};
  let result=c._composeSharedFrame(frame,null);
  assert.equal(result.dirty.pixelsUpdated,16000);
  const update=()=>{
    result=c._composeSharedFrame(frame,result.buffers);
    const fresh=c._composeSharedFrame(frame,null);
    assert.deepEqual(result.buffers.pixels,fresh.buffers.pixels);
    assert.deepEqual(result.buffers.sums,fresh.buffers.sums);
  };
  frame.sources[0]={...frame.sources[0],rgb:{r:20,g:180,b:255}};update();
  assert.ok(result.dirty.pixelsUpdated<1000);
  assert.equal(c._composeSharedFrame(frame,result.buffers).dirty,null);
  frame.sources[0]={...frame.sources[0],px:130};update();
  frame.sources.splice(1,1);update();
  frame.sources.reverse();update();assert.equal(result.dirty.pixelsUpdated,16000);
  frame.version=++c._wallConfigVersion;frame.walls=[{x1:20,y1:0,x2:20,y2:100}];update();
  assert.equal(result.dirty.pixelsUpdated,16000);
  frame.sources=[];update();assert.ok(result.buffers.pixels.every(v=>v===0));
});
test('scene membership cache skips recursive resolution on color-only changes but sees membership and availability changes',()=>{
  const c=Object.create(Card.prototype);
  c._config={entities:['light.a','light.b'],show_matching_scenes:true};
  c._selectedLights=new Set(['light.a']);
  c._hass={states:{'light.a':{state:'on',attributes:{brightness:50}},'light.b':{state:'on',attributes:{}},'scene.a':{state:'unknown',attributes:{entity_id:['light.a'],friendly_name:'One'}}}};
  let calls=0;const resolve=c._resolveSceneMembers.bind(c);c._resolveSceneMembers=(...args)=>{calls++;return resolve(...args)};
  assert.equal(c._getMatchingScenes().length,1);assert.equal(calls,1);
  c._hass={...c._hass,states:{...c._hass.states,'light.a':{state:'on',attributes:{brightness:90}}}};
  assert.equal(c._getMatchingScenes().length,1);assert.equal(calls,1);
  c._hass.states={...c._hass.states,'scene.a':{state:'unavailable',attributes:{entity_id:['light.a'],friendly_name:'One'}}};
  assert.equal(c._getMatchingScenes()[0].available,false);assert.equal(calls,2);
  c._hass.states={...c._hass.states,'scene.a':{state:'unknown',attributes:{entity_id:['light.b'],friendly_name:'One'}}};
  assert.equal(c._getMatchingScenes().length,0);assert.equal(calls,3);
  assert.equal(c._getMatchingScenes(true).length,0);assert.equal(calls,4);
});

test('adaptive resolution reduces only expensive active frames and restores the configured target',()=>{
  assert.equal(Card.sharedRasterResolution(384,true,true),250);
  assert.equal(Card.sharedRasterResolution(384,true,false),384);
  assert.equal(Card.sharedRasterResolution(384,false,true),384);
  assert.equal(Card.sharedRasterResolution(128,true,true),128);
  assert.equal(Card.sharedRasterResolution(640,true,true),256);
});
test('worker source executes the same incremental renderer with no DOM and preserves pixels',()=>{
  const c=Object.create(Card.prototype);c._wallConfigVersion=1;
  const gc=c._normalizeGlowConfig({enabled:true,shape:'custom',width:70,length:70,custom_shape:[[0,1],[90,.7],[180,.8],[270,.5]]});
  const frame={cols:100,rows:60,cw:500,ch:300,version:1,walls:[{x1:50,y1:10,x2:50,y2:90}],sources:[{id:'a',px:200,py:120,gc,length:70,rgb:{r:100,g:150,b:250},strength:.8}]};
  const messages=[],self={postMessage:m=>messages.push(m)};
  new Function('self',Card.sharedWorkerSource())(self);
  self.onmessage({data:{seq:1,frame}});
  assert.equal(messages[0].seq,1);assert.equal(messages[0].error,undefined);
  assert.deepEqual(messages[0].pixels,c._composeSharedFrame(frame,null).buffers.pixels);
  frame.sources[0]={...frame.sources[0],rgb:{r:200,g:50,b:10}};
  self.onmessage({data:{seq:2,frame}});
  assert.deepEqual(messages[1].pixels,c._composeSharedFrame(frame,null).buffers.pixels);
});

test('scene palette previews use stored states, mark off and unknown, and sanitize manual colors',()=>{
  const c=Object.create(Card.prototype);
  const palette=c._scenePalette({'light.a':{state:'on',rgb_color:[250,20,50],brightness:255},'light.b':{state:'off'},'light.c':{state:'on',color_temp_kelvin:3000},'light.d':{state:'on'},'switch.a':{state:'on'}});
  assert.equal(palette.reduce((n,v)=>n+v.count,0),4);
  assert.ok(palette.some(v=>v.kind==='off'));
  assert.ok(palette.some(v=>v.kind==='unknown'));
  assert.ok(palette.some(v=>v.kind==='color'&&v.rgb[0]===250&&v.rgb[1]===20));
  assert.deepEqual(Card.normalizeScenePreviews({'scene.good':['#FF9988','red','<img>','#001122'],'light.bad':['#123456']}),{'scene.good':['#ff9988','#001122']});
  assert.equal(c._sceneStateSwatch({state:'on',hs_color:[120,100]}).rgb[1],255);
});

test('palette assignment balances colors and retains fixture-specific brightness',()=>{
  const c=Object.create(Card.prototype);
  const slots=Array.from({length:10},(_,i)=>({id:'light.'+i,rgb:true,brightness:30+i*15,color:{rgb_color:[1,2,3]}}));
  slots.push({id:'light.temperature',rgb:false,brightness:100,color:{color_temp_kelvin:2700}});
  const colors=['#ff0000','#00ff00','#0000ff'];
  const plan=c._makePalettePlan(slots,colors,()=>.42);
  assert.equal(plan.length,10);
  const counts={};for(const p of plan){const k=p.data.rgb_color.join(',');counts[k]=(counts[k]||0)+1;assert.equal(p.data.brightness,slots.find(s=>s.id===p.id).brightness);}
  assert.equal(Object.keys(counts).length,3);assert.equal(Math.max(...Object.values(counts))-Math.min(...Object.values(counts)),1);
});

test('Multi-select button takes the first corner that covers nothing, else shrinks to its icon in the least crowded corner',()=>{
  const full={w:100,h:36},icon={w:36,h:36};
  // Nothing in the way: top right, full size.
  assert.deepEqual(Card.chooseToggleCorner(400,300,full,icon,[]),{corner:'top-right',iconOnly:false});
  // A light under the top-right corner: the next free corner keeps the label.
  assert.deepEqual(Card.chooseToggleCorner(400,300,full,icon,[{x:330,y:10,w:30,h:30}]),{corner:'top-left',iconOnly:false});
  // Every corner taken at full size: icon only, where the icon itself covers the fewest lights.
  const crowded=[{x:300,y:10,w:30,h:30},{x:60,y:10,w:30,h:30},{x:300,y:260,w:30,h:30},{x:20,y:262,w:30,h:30},{x:70,y:262,w:30,h:30}];
  assert.deepEqual(Card.chooseToggleCorner(400,300,full,icon,crowded),{corner:'top-right',iconOnly:true});
});

test('gesture preview is drawn instead of sent, survives until Home Assistant reports, and never leaks into service state',()=>{
  const card=Object.create(Card.prototype);
  const st=(rgb,brightness)=>({state:'on',attributes:{rgb_color:rgb,brightness,supported_color_modes:['rgb','color_temp']}});
  card._hass={states:{'light.a':st([255,0,0],200),'light.b':st([0,255,0],100)}};
  card._config={relative_brightness:false,entities:['light.a','light.b']};
  card._selectedLights=new Set(['light.a']);
  card._getControlledEntities=()=>['light.a'];card._expandUndoTargets=ids=>ids;
  const painted=[];card._schedulePreviewPaint=ids=>painted.push([...ids]);
  card._previewGesture('color',[10,20,30]);
  assert.deepEqual(card._visualState('light.a').attributes.rgb_color,[10,20,30]);
  assert.deepEqual(card._hass.states['light.a'].attributes.rgb_color,[255,0,0],'the reported state is untouched');
  assert.equal(card._visualState('light.b'),card._hass.states['light.b'],'lights outside the gesture show the report');
  card._previewGesture('brightness',0);
  assert.equal(card._visualState('light.a').state,'off');
  assert.deepEqual(card._visualState('light.a').attributes.rgb_color,[10,20,30],'a second gesture builds on the first');
  card._previewGesture('temperature',3000);
  assert.equal(card._visualState('light.a').state,'on');
  assert.equal(card._visualState('light.a').attributes.color_temp_kelvin,3000);
  // Not committed: a report must not end a drag in progress.
  const next={states:{...card._hass.states,'light.a':st([1,2,3],50)}};
  card._settleGesturePreview(card._hass,next);
  assert.ok(card._gesturePreview);
  const realSetTimeout=globalThis.setTimeout;let held=null;
  globalThis.setTimeout=(fn,ms)=>{held=ms;return 1;};
  try{card._commitGesturePreview();}finally{globalThis.setTimeout=realSetTimeout;}
  assert.equal(held,Card.PREVIEW_HOLD_MS);
  card._settleGesturePreview(card._hass,next);
  assert.equal(card._gesturePreview,null,'the first report after release ends the preview');
  assert.ok(painted.length>=3);
});

test('scenes: a deleted member does not hide a scene, and always_show_scenes lists the card’s scenes with nothing selected',()=>{
  const card=Object.create(Card.prototype);
  const light=()=>({state:'on',attributes:{supported_color_modes:['rgb']}});
  const scene=(name,ids)=>({state:'2026-01-01T00:00:00+00:00',attributes:{friendly_name:name,entity_id:ids,id:name}});
  card._hass={states:{'light.a':light(),'light.b':light(),'light.elsewhere':light(),'switch.tv':{state:'on',attributes:{}},
    'scene.zebra':scene('Zebra',['light.a','light.b']),'scene.alpha':scene('Alpha',['light.a','light.removed']),
    'scene.mixed':scene('Mixed',['light.b','switch.tv']),'scene.other':scene('Other',['light.elsewhere'])},entities:{}};
  card._config={show_matching_scenes:true,always_show_scenes:true,scene_members:{},entities:['light.a','light.b'],default_entity:null};
  card._selectedLights=new Set();card._zigbeeGroups=new Map();
  card._getControlledEntities=()=>[...card._selectedLights];
  // Nothing selected: by name; "Other" has no light on this card; "Mixed" is listed although it also switches a TV.
  assert.deepEqual(card._getMatchingScenes().map(s=>[s.name,s.count]),[['Alpha',1],['Mixed',1],['Zebra',2]]);
  // A selection narrows the list to scenes that change only selected lights.
  card._selectedLights=new Set(['light.a','light.b']);
  assert.deepEqual(card._getMatchingScenes().map(s=>s.name),['Zebra','Alpha']);
  // Without the option, nothing is listed until lights are selected.
  card._config={...card._config,always_show_scenes:false};card._selectedLights=new Set();card._sceneCatalog=null;
  assert.deepEqual(card._getMatchingScenes(),[]);
});
