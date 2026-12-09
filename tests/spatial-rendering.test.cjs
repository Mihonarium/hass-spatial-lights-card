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
  assert.ok(mask[50*100+35]>0);
  assert.equal(mask[50*100+60],0);
  assert.equal(card._sharedMask('light.a',25,50,glow,100,100,100,100,100,walls),mask);
  card._wallConfigVersion++;
  assert.ok(card._sharedMask('light.a',25,50,glow,100,100,100,100,100,[])[50*100+60]>0);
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
