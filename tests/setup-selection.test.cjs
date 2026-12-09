const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const src=readFileSync(join(__dirname,'..','hass-spatial-lights-card.js'),'utf8');
const Card=new Function('HTMLElement','customElements','window','console','crypto',src+'\nreturn SpatialLightColorCard;')(class {},{get:()=>null,define:()=>{}},{prompt:()=> 'Evening',alert:()=>{}},{info(){},warn(){}},{randomUUID:()=> '00000000-0000-4000-8000-000000000001'});
const states={
  'light.a':{state:'on',attributes:{color_mode:'rgbw',rgbw_color:[255,50,20,30],brightness:64}},
  'light.b':{state:'on',attributes:{color_mode:'white',brightness:128}},
  'light.c':{state:'off',attributes:{}},
  'light.protected':{state:'on',attributes:{brightness:100}},
  'light.unrelated':{state:'on',attributes:{brightness:200}},
  'light.inner':{state:'on',attributes:{entity_id:['light.b','light.protected']}},
  'light.room':{state:'on',attributes:{entity_id:['light.a','light.inner','light.c']}},
};
const makeCard=()=>{
  const c=Object.create(Card.prototype);
  c._config={group_selection_exclusions:['light.protected'],entities:['light.a','light.b','light.c','light.room','light.protected','light.unrelated']};
  c._hass={states:JSON.parse(JSON.stringify(states))};
  c._selectedLights=new Set(['light.room']);
  return c;
};
test('protected nested members never enter indirect light commands or scene capture',()=>{
  const c=makeCard();
  assert.deepEqual(c._getControlledEntities(),['light.a','light.b','light.c']);
  assert.deepEqual(c._safeSelectionOperands(['light.protected']),['light.protected']);
  assert.deepEqual(c._captureSceneStates(),{
    'light.a':{state:'on',brightness:64,rgbw_color:[255,50,20,30],color_mode:'rgbw'},
    'light.b':{state:'on',brightness:128,color_mode:'white'},
    'light.c':{state:'off'}
  });
});
test('persistent scene API receives only selected leaf lights and never overwrites a named scene',async()=>{
  const c=makeCard(),calls=[];
  c._hass.callApi=async(...args)=>calls.push(args);c._announce=()=>{};
  assert.equal(await c._saveSelectionScene(),true);
  assert.equal(calls[0][0],'POST');
  assert.equal(calls[0][1],'config/scene/config/00000000000040008000000000000001');
  assert.equal(calls[0][2].name,'Evening');
  assert.deepEqual(Object.keys(calls[0][2].entities),['light.a','light.b','light.c']);
});
test('relative brightness preserves ratios even after switching off',()=>{
  const c=makeCard();
  assert.deepEqual(Card.scaleBrightnessRatios([50,100],255),[128,255]);
  assert.deepEqual(Card.scaleBrightnessRatios([50,100],0),[0,0]);
  assert.deepEqual(c._relativeBrightnessLevels(['light.a','light.b']),[64,128]);
  c._relativeBrightnessBasis=null;
  c._hass.states['light.a']={state:'off',attributes:{}};
  c._hass.states['light.b']={state:'off',attributes:{}};
  assert.deepEqual(c._relativeBrightnessLevels(['light.a','light.b']),[64,128]);
});
test('selection scripts receive protected selection targets, not configured entity_id override',async()=>{
  const c=makeCard(),calls=[];
  c._config.script_buttons=c._normalizeSelectionScripts([{script:'script.flash',data:{entity_id:'light.unrelated'}}]);
  c._hass.callService=async(...args)=>calls.push(args);c._announce=()=>{};
  assert.equal(await c._runSelectionScript(0),true);
  assert.deepEqual(calls,[['script','flash',{entity_id:['light.a','light.b','light.c']}]]);
});
test('area setup uses explicit entity area and device fallback',()=>{
  const h={entities:{'light.a':{area_id:'kitchen',device_id:'d'},'light.b':{device_id:'d'}},devices:{d:{area_id:'living'}},areas:{kitchen:{name:'Kitchen'},living:{name:'Living room'}}};
  const c=Card.areaSetupLayout(h,['light.a','light.b']);
  assert.deepEqual(c.floorplan_geometry.areas.map(a=>a.name),['Kitchen','Living room']);
  assert.equal(c.entities.length,2);
  assert.ok(c.positions['light.a'].x!==c.positions['light.b'].x||c.positions['light.a'].y!==c.positions['light.b'].y);
});
test('automatic room detection separates closed rooms and rejects exterior',()=>{
  const walls=[{x1:10,y1:10,x2:90,y2:10},{x1:90,y1:10,x2:90,y2:90},{x1:90,y1:90,x2:10,y2:90},{x1:10,y1:90,x2:10,y2:10},{x1:50,y1:10,x2:50,y2:90}];
  const rooms=Card.detectRoomCells(walls,100,100);
  assert.equal(rooms.rooms.length,2);assert.ok(rooms.roomAt(25,25)>0);assert.ok(rooms.roomAt(25,25)!==rooms.roomAt(75,25));assert.equal(rooms.roomAt(2,2),0);
});
test('percent glow size preserves proportional reach and legacy pixel values',()=>{
  assert.equal(Card.normalizeGlowSize(' 20% ',60),'20%');
  assert.equal(Card.resolveGlowSize('20%',400,60),80);
  assert.equal(Card.resolveGlowSize('20%',800,60),160);
  assert.equal(Card.resolveGlowSize(60,800,60),60);
});
test('floating controls prefer positions without covered fixtures',()=>{
  const p=Card.chooseFloatingPosition(400,300,160,130,[{x:200,y:150,r:20,selected:true},{x:70,y:50,r:20}]);
  assert.equal(p.cover,0);assert.ok(p.x>=0&&p.x<=240&&p.y>=0&&p.y<=170);
});
test('plan check offers reversible duplicate and small-gap repairs',()=>{
  const draft={plan:{width:100,height:100,walls:[{x1:0,y1:0,x2:90,y2:0},{x1:90,y1:0,x2:0,y2:0},{x1:93,y1:0,x2:93,y2:90}],openings:[]},lights:[]};
  const issues=Card.checkGeometryDraft(draft);
  assert.ok(issues.some(x=>x.kind==='duplicate'));assert.ok(issues.some(x=>x.kind==='gap'));
  assert.equal(Card.repairGeometryIssue(draft,issues.find(x=>x.kind==='duplicate')),true);
  assert.equal(draft.plan.walls.length,2);
  const gap=Card.checkGeometryDraft(draft).find(x=>x.kind==='gap');
  assert.equal(Card.repairGeometryIssue(draft,gap),true);
  assert.ok(!Card.checkGeometryDraft(draft).some(x=>x.kind==='gap'));
});
test('scanline shadow spans match the reference ray intersection predicate',()=>{
  let seed=271828;const rand=()=>((seed=Math.imul(1664525,seed)+1013904223|0)>>>0)/4294967296;
  for(let n=0;n<20;n++){
    const cw=350,ch=240,cols=43,rows=29,px=rand()*cw,py=rand()*ch;
    const walls=Array.from({length:8},()=>({x1:rand()*cw,y1:rand()*ch,x2:rand()*cw,y2:rand()*ch}));
    const mask=Card.sharedWallOcclusion(px,py,cols,rows,cw,ch,walls);
    for(let y=0;y<rows;y++)for(let x=0;x<cols;x++){
      const blocked=walls.some(w=>Card.prototype._isRayBlockedBySegment(px,py,(x+.5)*cw/cols,(y+.5)*ch/rows,w.x1,w.y1,w.x2,w.y2));
      assert.equal(mask[y*cols+x],Number(blocked));
    }
  }
});

test('placement assistant keeps only unplaced lights in the queue and serializes ordinary positions',()=>{
  const base={entities:['light.a','light.b','light.c','switch.d'],positions:{'light.a':{x:0,y:20},'light.c':{x:null,y:10}},aspect_ratio:'2:1'};
  const d=Card.geometryEditorDraft(base);
  assert.deepEqual(Card.geometryPlacementQueue(d),['light.b','light.c']);
  const before=JSON.parse(JSON.stringify(d));
  assert.equal(Card.placeGeometryLight(d,'light.b',{x:400,y:200}),true);
  assert.deepEqual(Card.geometryPlacementQueue(d),['light.c']);
  assert.equal(Card.placeGeometryLight(d,'light.c',{x:Infinity,y:4}),false);
  assert.equal(Card.placeGeometryLight(d,'switch.d',{x:20,y:4}),false);
  assert.deepEqual(Card.geometryPlacementQueue(before),['light.b','light.c']);
  const c=Card.geometryEditorConfig(d,base);
  assert.deepEqual(c.positions['light.b'],{x:40,y:40});
  assert.ok(!JSON.stringify(c).includes('placementPending'));
});
test('native identify requests a short flash only for an available individual supporting FLASH, retaining the requested power state',async()=>{
  const calls=[],h={states:{
    'light.on':{state:'on',attributes:{supported_features:8}},
    'light.off':{state:'off',attributes:{supported_features:40}},
    'light.no':{state:'on',attributes:{supported_features:32}},
    'light.group':{state:'on',attributes:{supported_features:8,entity_id:['light.on']}},
    'light.hidden_group':{state:'on',attributes:{supported_features:8}},
    'light.unavailable':{state:'unavailable',attributes:{supported_features:8}}
  },entities:{'light.hidden_group':{platform:'group'}},callService:async(...a)=>calls.push(a)};
  assert.equal(await Card.identifyGeometryLight(h,'light.on'),true);
  assert.equal(await Card.identifyGeometryLight(h,'light.off'),true);
  for(const id of ['light.no','light.group','light.hidden_group','light.unavailable','light.missing'])assert.equal(await Card.identifyGeometryLight(h,id),false);
  assert.deepEqual(calls,[['light','turn_on',{entity_id:'light.on',flash:'short'}],['light','turn_off',{entity_id:'light.off',flash:'short'}]]);
});
