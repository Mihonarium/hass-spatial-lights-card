const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const src=readFileSync(join(__dirname,'..','hass-spatial-lights-card.js'),'utf8');
const Card=new Function('HTMLElement','customElements','window','console',src+'\nreturn SpatialLightColorCard;')(class {},{get:()=>null,define:()=>{}},{},{info(){},warn(){}});
const sample={type:'custom:easy-floorplan-card',width:1000,height:600,rotation:90,skin:'pastel',floors:[
  {id:'ground',walls:[{x1:0,y1:100,x2:1000,y2:100}],openings:[{type:'passage',x:500,y:100,length:100,angle:0}],
    items:[{entity:'light.a',x:300,true:200,name:'Lamp',glow:true},{entity:'light.a',x:500,y:500},{entity:'sensor.t',x:20,y:20},{entity:'light.b',x:700,y:200}],
    areas:[{name:'<img onerror="test">',points:[{x:10,y:10},{x:30,y:10},{x:30,y:30},{x:10,y:30}],sideWalls:{bottom:'wall'}}],
    furniture:[{type:'bed',x:100,y:100,w:80,h:100,color:'red'}]},
  {id:'upstairs',items:[{entity:'light.upstairs',x:100,y:100}]}
]};
test('rotation, floor selection and native layout conversion',()=>{
  const {config,duplicates}=Card.importEasyFloorplan(sample,'ground',{controls_below:false,default_entity:'light.old'});
  assert.equal(config.aspect_ratio,'600:1000');
  assert.ok(Math.abs(config.positions['light.a'].x-66.6666666667)<.0001);
  assert.equal(config.positions['light.a'].y,30);
  assert.deepEqual(config.entities,['light.a','light.b']);
  assert.equal(config.canvas_elements[0].entity,'sensor.t');
  assert.equal(config.controls_below,false);
  assert.equal(config.default_entity,undefined);
  assert.equal(duplicates,1);
  assert.equal(config.glow_walls.length,3);
  assert.deepEqual(Card.importEasyFloorplan(sample,'upstairs').config.entities,['light.upstairs']);
});
test('declarative plan rendering and safe input',()=>{
  const card=Object.create(Card.prototype);
  const {config}=Card.importEasyFloorplan(sample,'ground');
  card._config={floorplan_geometry:Card.normalizeImportedPlan(config.floorplan_geometry)};
  const html=card._renderImportedPlan();
  assert.ok(html.includes('#fdf7f9'));
  assert.ok(html.includes('&lt;img'));
  assert.ok(!html.includes('<img'));
  assert.equal(Card.normalizeImportedPlan({image:'javascript:alert(1)'}).image,undefined);
  assert.equal(card._config.floorplan_geometry.walls.length,config.floorplan_geometry.walls.length);
});
test('opening shadow semantics and normalized round-trip',()=>{
  const p=Card.normalizeImportedPlan({walls:[{x1:0,y1:100,x2:1000,y2:100}],openings:[
    {type:'door',x:100,y:100,length:50,invert:true},
    {type:'window',x:250,y:100,length:50},
    {type:'passage',x:500,y:100,length:100}
  ]});
  assert.equal(p.openings[0].open,false);
  assert.equal(Card.normalizeImportedPlan(p).openings[0].open,false);
  assert.equal(Card.importedWallSegments(p,true).length,2);
  assert.equal(Card.importedWallSegments(p).length,4);
});
test('find source cards in sections and nested cards',()=>{
  assert.equal(Card.findEasyFloorplanCards({views:[{sections:[{cards:[{type:'vertical-stack',cards:[sample]}]}]}]}).length,1);
  assert.equal(Card.findEasyFloorplanCards({views:[{cards:[{type:'entities'}]}]}).length,0);
});
