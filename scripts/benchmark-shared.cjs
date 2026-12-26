// Synthetic warm-cache compositor benchmark; no timing thresholds.
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {performance}=require('node:perf_hooks');
const assert=require('node:assert/strict');
const source=readFileSync(join(__dirname,'..','hass-spatial-lights-card.js'),'utf8');
const Card=new Function('HTMLElement','customElements','window','console',source+'\nreturn SpatialLightColorCard;')(class {},{get:()=>null,define:()=>{}},{},{info(){},warn(){}});
const c=Object.create(Card.prototype);c._wallConfigVersion=1;
const gc=c._normalizeGlowConfig({enabled:true,shape:'round',width:180,length:180,scale_with_brightness:false});
const frame={cols:384,rows:256,cw:960,ch:640,version:1,walls:[],sources:Array.from({length:50},(_,i)=>({id:'light.'+i,px:48+i%10*96,py:64+Math.floor(i/10)*128,gc,length:180,rgb:{r:255,g:170,b:110},strength:.8}))};
let result=c._composeSharedFrame(frame,null);
const timings={fullOne:[],dirtyOne:[],fullFive:[],dirtyFive:[]},dirtyPixels=[];
const measure=(key,fn)=>{const t=performance.now(),value=fn();timings[key].push(performance.now()-t);return value;};
for(let k=0;k<20;k++){
  const i=k*7%50;
  frame.sources[i]={...frame.sources[i],rgb:{r:20+k*10,g:50+k*9,b:220}};
  result=measure('dirtyOne',()=>c._composeSharedFrame(frame,result.buffers));
  dirtyPixels.push(result.dirty.pixelsUpdated);
  const full=measure('fullOne',()=>c._composeSharedFrame(frame,null));
  assert.deepEqual(result.buffers.pixels,full.buffers.pixels);
  for(let j=0;j<5;j++){const i=(k*5+j)%50;frame.sources[i]={...frame.sources[i],rgb:{r:180,g:40+k*10,b:30+j*42}};}
  result=measure('dirtyFive',()=>c._composeSharedFrame(frame,result.buffers));
  const fresh=measure('fullFive',()=>c._composeSharedFrame(frame,null));
  assert.deepEqual(result.buffers.pixels,fresh.buffers.pixels);
}
const median=arr=>{const a=arr.slice().sort((a,b)=>a-b);return (a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2};
const medians=Object.fromEntries(Object.entries(timings).map(([key,values])=>[key,Number(median(values.slice(3)).toFixed(3))]));
console.log(JSON.stringify({scenario:'50 warm-cache lights, 384x256 raster',medianMs:medians,medianPixelsUpdatedOne:median(dirtyPixels),totalPixels:frame.cols*frame.rows,exactPixels:true},null,2));
