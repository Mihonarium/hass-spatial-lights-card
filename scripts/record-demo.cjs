// Capture the real custom card using mock HA state/service APIs.
// Run from repo root after installing Playwright and Chromium:
// node scripts/record-demo.cjs && ffmpeg ... (see CI workflow).
const {chromium}=require('playwright');
const {mkdirSync}=require('node:fs');
const {resolve}=require('node:path');
const assert=require('node:assert/strict');

(async()=>{
  const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
  try {
    const page=await browser.newPage({viewport:{width:1040,height:880},deviceScaleFactor:1});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.setContent('<!doctype html><meta charset="utf-8"><style>'+
      '*{box-sizing:border-box}body{margin:0;background:#0b101a;color:#f0f3f8;font:16px system-ui,sans-serif;--primary-background-color:#0b101a;--card-background-color:#111b2b;--primary-text-color:#e4ebf5;--secondary-text-color:#aab8ca;--primary-color:#80b9ff}'+
      'header{height:70px;display:flex;align-items:center;justify-content:space-between;padding:0 36px;border-bottom:1px solid #223047}header strong{font-size:23px;letter-spacing:-.7px}header span{font-size:13px;color:#91a5c1}main{width:968px;margin:16px auto 0}ha-card,spatial-light-color-card{display:block}ha-card{border:1px solid #28394e;border-radius:12px;overflow:hidden;--ha-card-border-radius:12px}'+
      '#caption{position:fixed;left:36px;right:36px;bottom:22px;display:flex;align-items:center;gap:16px;background:#111c2b;border:1px solid #2a3d56;border-radius:12px;padding:12px 18px;min-height:66px}#step{font-size:12px;letter-spacing:.12em;font-weight:700;color:#87b9fb;white-space:nowrap}#headline{font-size:21px;font-weight:650;letter-spacing:-.4px}#detail{font-size:13px;color:#a6b8cd;margin-top:3px}'+
      '#cursor{position:fixed;left:0;top:0;width:24px;height:24px;pointer-events:none;z-index:99999;filter:drop-shadow(0 2px 3px #000);transform:translate(-4px,-3px)}#cursor svg{width:24px;height:24px}#cursor.down::after{content:"";position:absolute;width:34px;height:34px;top:-12px;left:-12px;border:2px solid #bde5ff;border-radius:50%;box-shadow:0 0 12px #70b5ff}'+
      '</style><header><strong>Spatial Lights</strong><span>ACTUAL CARD · SIMULATED HOME</span></header><main></main><div id="caption"><span id="step"></span><div><div id="headline"></div><div id="detail"></div></div></div><div id="cursor" hidden><svg viewBox="0 0 24 24"><path d="M3 2 3 20 8 15 12 22 15 20 11 13 19 13Z" fill="#fff" stroke="#101827" stroke-width="1.5"/></svg></div>');
    await page.evaluate(()=>{
      for(const name of ['ha-card','ha-icon','ha-entity-picker','ha-picture-upload','ha-switch']){
        if(!customElements.get(name))customElements.define(name,class extends HTMLElement{});
      }
      const cursor=document.getElementById('cursor');
      window.addEventListener('pointermove',e=>{cursor.hidden=false;cursor.style.left=e.clientX+'px';cursor.style.top=e.clientY+'px';},true);
      window.addEventListener('pointerdown',()=>cursor.classList.add('down'),true);
      window.addEventListener('pointerup',()=>cursor.classList.remove('down'),true);
    });
    await page.addScriptTag({path:resolve(__dirname,'../hass-spatial-lights-card.js')});
    const fixtures=[
      ['living_left',135,112,235,[255,183,107]],['living_ceiling',250,125,240,[255,205,149]],['living_right',380,120,160,[255,166,99]],['living_lamp',100,225,150,[255,130,76]],['living_strip',390,245,120,[255,140,173]],
      ['kitchen_1',540,80,220,[255,215,161]],['kitchen_2',680,80,210,[255,215,161]],['dining',600,195,180,[255,176,102]],
      ['office_1',800,92,180,[113,172,255]],['office_2',930,115,185,[143,99,255]],['desk',890,235,150,[84,169,255]],
      ['bed_left',105,395,160,[255,165,100]],['bed_right',335,395,150,[255,140,114]],['bed_ceiling',220,465,100,[255,152,113]],
      ['hall_1',460,330,120,[255,204,150]],['hall_2',460,470,120,[255,204,150]],
      ['bath_1',610,395,190,[181,227,255]],['bath_2',610,475,150,[181,227,255]],
      ['studio_1',790,385,190,[174,111,255]],['studio_2',930,390,180,[255,103,176]],['studio_3',860,480,110,[139,99,255]]
    ];
    await page.evaluate(fixtures=>{
      const width=1000,height=550,ids=fixtures.map(f=>'light.'+f[0]);
      const positions=Object.fromEntries(fixtures.map(([name,x,y])=>['light.'+name,{x:100*x/width,y:100*y/height}]));
      const rect=(name,l,t,r,b,color)=>({name,points:[{x:l,y:t},{x:r,y:t},{x:r,y:b},{x:l,y:b}],showName:false,color,opacity:.28});
      const wall=(x1,y1,x2,y2)=>({x1,y1,x2,y2,thickness:5});
      const furniture=(type,x,y,w,h,angle=0,color='#798a9f')=>({type,x,y,w,h,angle,color});
      const plan={width,height,skin:'default',
        areas:[rect('Living',25,25,430,300,'#3e4854'),rect('Kitchen',430,25,735,300,'#394b55'),rect('Office',735,25,975,300,'#34455a'),rect('Bedroom',25,300,400,525,'#554853'),rect('Hall',400,300,520,525,'#394352'),rect('Bath',520,300,700,525,'#365666'),rect('Studio',700,300,975,525,'#423d57')],
        walls:[wall(25,25,975,25),wall(975,25,975,525),wall(975,525,25,525),wall(25,525,25,25),wall(25,300,975,300),wall(430,25,430,300),wall(735,25,735,300),wall(400,300,400,525),wall(520,300,520,525),wall(700,300,700,525)],
        openings:[{type:'passage',x:440,y:300,length:65,angle:0},{type:'door',x:400,y:410,length:58,angle:90},{type:'door',x:520,y:410,length:58,angle:90},{type:'door',x:760,y:300,length:60,angle:0},{type:'door',x:700,y:470,length:55,angle:90},{type:'window',x:230,y:25,length:170,angle:0},{type:'window',x:850,y:25,length:120,angle:0},{type:'window',x:200,y:525,length:120,angle:0}],
        furniture:[furniture('sofa',250,175,205,75,0),furniture('coffee-table',250,242,80,42),furniture('plant',55,60,35,35),furniture('tv',250,280,140,24),furniture('table',600,195,135,90),furniture('counter',570,45,245,35),furniture('sink',665,45,48,26),furniture('desk',865,195,140,65),furniture('chair',865,240,45,45),furniture('bed',220,410,150,150),furniture('wardrobe',75,480,75,35),furniture('shower',660,340,56,65),furniture('toilet',550,470,44,55),furniture('sofa',850,438,170,65),furniture('plant',940,490,35,35)],
        texts:[['LIVING',225,49],['KITCHEN / DINING',580,122],['OFFICE',855,49],['BEDROOM',210,327],['HALL',460,512],['BATH',610,327],['STUDIO',840,327]].map(([text,x,y])=>({text,x,y,size:13,color:'#a9bbce'}))};
      let states=Object.fromEntries(fixtures.map(([name,x,y,brightness,rgb])=>{
        const id='light.'+name;
        return [id,{entity_id:id,state:'on',attributes:{friendly_name:name.replaceAll('_',' '),brightness,color_mode:'rgb',rgb_color:rgb,supported_color_modes:['rgb','color_temp'],min_color_temp_kelvin:2200,max_color_temp_kelvin:6500,supported_features:8}}];
      }));
      const presets={};
      const living=ids.filter(id=>id.startsWith('light.living_'));
      const snapshot=(targets)=>Object.fromEntries(targets.map(id=>[id,{state:states[id].state,brightness:states[id].attributes.brightness,rgb_color:states[id].attributes.rgb_color,color_mode:'rgb'}]));
      const addScene=(id,name,entities)=>{presets[id]=entities;states={...states,[id]:{entity_id:id,state:'scening',attributes:{friendly_name:name,entity_id:Object.keys(entities)}}};};
      addScene('scene.warm_evening','Warm evening',snapshot(living));
      addScene('scene.cinema','Cinema',Object.fromEntries(living.map((id,i)=>[id,{state:'on',brightness:75+i*12,rgb_color:i%2?[255,120,183]:[108,91,255]}])));
      const card=document.createElement('spatial-light-color-card');
      card.setConfig({entities:ids,positions,aspect_ratio:'1000:550',floorplan_geometry:plan,glow_walls:card.constructor.planShadowWalls(card.constructor.normalizeImportedPlan(plan)),theme_mode:'dark',icon_style:'emoji',show_entity_icons:false,label_mode:'none',light_size:28,controls_below:true,always_show_controls:true,show_multi_select:true,relative_brightness:true,show_save_scene:true,show_matching_scenes:true,shuffle_colors:true,undo:true,undo_external:false,selection_shape:'hold_lasso',tap_room_to_select:true,auto_room_detection:true,light_single_tap:false,glow_renderer:'shared',shared_field_resolution:320,glow:{enabled:true,shape:'round',width:'24%',length:'24%',intensity:1.0,scale_with_brightness:true},color_presets:['#ffac6c','#e491ff','#65b8ff']});
      const apply=(id,data,on=true)=>{
        if(!states[id]||!id.startsWith('light.'))return;
        const old=states[id],attrs={...old.attributes};
        if(data.brightness!=null)attrs.brightness=data.brightness;
        if(data.rgb_color){attrs.rgb_color=[...data.rgb_color];attrs.color_mode='rgb';}
        if(data.color_temp_kelvin){attrs.color_mode='color_temp';attrs.color_temp_kelvin=data.color_temp_kelvin;}
        states={...states,[id]:{...old,state:on?'on':'off',attributes:attrs}};
      };
      const calls=[];window.demoCalls=calls;
      const publish=()=>{card.hass={...hass,states};};
      const hass={states,user:{is_admin:true},entities:{},devices:{},areas:{},localize:()=>'',callWS:async()=>[],
        callService:async(domain,service,data={})=>{
          calls.push([domain,service,data]);
          const targets=Array.isArray(data.entity_id)?data.entity_id:[data.entity_id];
          if(domain==='light')for(const id of targets)apply(id,data,service!=='turn_off'&&data.brightness!==0);
          if(domain==='scene'&&service==='turn_on')for(const id of targets)for(const [light,st] of Object.entries(presets[id]||{}))apply(light,st,st.state==='on');
          publish();
        },
        callApi:async(method,path,data)=>{
          calls.push([method,path,data]);
          if(method==='POST'&&path.startsWith('config/scene/config/')){
            addScene('scene.demo_saved',data.name,data.entities);publish();
          }
        }
      };
      document.querySelector('main').append(card);card.hass=hass;window.card=card;
    },fixtures);
    const canvas=page.locator('#canvas');
    await canvas.waitFor();
    mkdirSync('demo-frames',{recursive:true});
    let frame=0;
    async function capture(n=1){for(let i=0;i<n;i++){await page.waitForTimeout(45);await page.screenshot({path:'demo-frames/'+String(frame++).padStart(5,'0')+'.png',animations:'allow'});}}
    async function caption(step,headline,detail){
      await page.evaluate(([step,headline,detail])=>{for(const [id,v] of [['step',step],['headline',headline],['detail',detail]])document.getElementById(id).textContent=v;},[step,headline,detail]);
    }
    async function move(x,y,n=7){
      const from=await page.evaluate(()=>{const r=document.getElementById('cursor');return [parseFloat(r.style.left)||0,parseFloat(r.style.top)||0]});
      for(let i=1;i<=n;i++){const t=i/n;await page.mouse.move(from[0]+(x-from[0])*t,from[1]+(y-from[1])*t);await capture();}
    }
    async function click(x,y){await move(x,y);await page.mouse.click(x,y);await page.evaluate(()=>document.getElementById('cursor').classList.add('down'));await capture(2);await page.evaluate(()=>document.getElementById('cursor').classList.remove('down'));await capture(5);}
    async function center(locator){const b=await locator.boundingBox();assert.ok(b,'Control not visible');return [b.x+b.width/2,b.y+b.height/2];}
    async function clickLoc(locator){await locator.waitFor();await click(...await center(locator));}
    async function pos(x,y){const b=await canvas.boundingBox();return [b.x+b.width*x/1000,b.y+b.height*y/550];}
    const selected=()=>page.evaluate(()=>[...window.card._selectedLights].sort());
    await caption('SPATIAL LIGHTS','See your lighting. Control it where it is.','21 independent lights, one interactive floor plan.');
    await capture(18);
    await caption('01 / SELECT','Click anywhere in a room','No scrolling through lists of entity names.');
    await click(...await pos(300,205));
    assert.equal((await selected()).length,5);
    await capture(8);
    await caption('02 / COLOR','One color wheel, every selected light','See the shared illumination change in real time.');
    const wheel=page.locator('#colorWheelMini'),wb=await wheel.boundingBox();assert.ok(wb);
    const wx=wb.x+wb.width/2,wy=wb.y+wb.height/2,r=Math.min(wb.width,wb.height)*.34;
    await move(wx+r,wy,7);await page.mouse.down();
    for(let i=1;i<=18;i++){const a=i/18*2.4;await page.mouse.move(wx+Math.cos(a)*r,wy+Math.sin(a)*r);await capture();}
    await page.mouse.up();await capture(10);
    assert.ok(await page.evaluate(()=>window.demoCalls.some(c=>c[0]==='light'&&c[2]?.rgb_color)));
    await caption('03 / BRIGHTNESS','Dim five lights together','Relative brightness preserves the balance between fixtures.');
    const slider=page.locator('#brightnessSlider'),sb=await slider.boundingBox();assert.ok(sb);
    const sx=sb.x+sb.width*.9,sy=sb.y+sb.height*.5;await move(sx,sy);await page.mouse.down();
    for(let i=1;i<=12;i++){await page.mouse.move(sx-sb.width*.48*i/12,sy);await capture();}
    await page.mouse.up();await capture(12);
    assert.ok(await page.evaluate(()=>window.demoCalls.some(c=>c[0]==='light'&&c[2]?.brightness!=null)));
    await caption('04 / MULTI-SELECT','Add or remove individual fixtures','Build exactly the selection you want, across rooms.');
    await clickLoc(page.locator('#multiSelectToggle'));
    await clickLoc(page.locator('.light[data-entity="light.dining"]'));
    assert.equal((await selected()).length,6);
    await clickLoc(page.locator('.light[data-entity="light.desk"]'));
    assert.equal((await selected()).length,7);
    await capture(6);
    await caption('05 / SCENES','Save this lighting as a scene','Only the seven selected lights are captured.');
    const save=page.locator('[data-save-light-scene]');await save.waitFor();
    const [savex,savey]=await center(save);await move(savex,savey);
    page.once('dialog',d=>d.accept('Late night'));
    await page.mouse.click(savex,savey);await capture(14);
    const saved=await page.evaluate(()=>window.demoCalls.find(c=>c[0]==='POST'));assert.ok(saved);assert.equal(Object.keys(saved[2].entities).length,7);
    await caption('06 / RECALL','Recall a scene in one click','The matching scene list follows your selection.');
    await clickLoc(page.locator('[data-matching-scene="scene.warm_evening"]'));
    await capture(9);
    await clickLoc(page.locator('[data-matching-scene="scene.demo_saved"]'));
    await capture(14);
    await caption('07 / LASSO','Draw around any group of lights','Hold empty space to switch from rectangular selection to lasso.');
    await clickLoc(page.locator('#multiSelectToggle'));
    const points=[[748,52],[968,52],[968,269],[749,269],[748,52]];
    let [px,py]=await pos(...points[0]);await move(px,py);await page.mouse.down();await page.waitForTimeout(360);await capture(3);
    for(let i=1;i<points.length;i++){const [nx,ny]=await pos(...points[i]);for(let j=1;j<=5;j++){await page.mouse.move(px+(nx-px)*j/5,py+(ny-py)*j/5);await capture();}px=nx;py=ny;}
    await page.mouse.up();await capture(12);
    assert.equal((await selected()).length,3);
    await caption('SPATIAL LIGHTS','Control a whole home like a single light.','Actual interface · simulated Home Assistant state and service responses.');
    await capture(24);
    assert.deepEqual(errors,[]);
    console.log('Captured '+frame+' actual Chromium frames.');
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1});
