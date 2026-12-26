'use strict';
const {mkdirSync}=require('node:fs');
const {join}=require('node:path');
const assert=require('node:assert/strict');
const {openStage}=require('./demo/stage.cjs');
const {buildHome}=require('./demo/apartment.cjs');
(async()=>{
  const dir=process.argv[2]||'ui-previews';mkdirSync(dir,{recursive:true});
  for(const [name,width,height,mobile] of [['desktop',960,920,false],['mobile',390,850,true]]){
    const home=buildHome('night');
    Object.assign(home.cardConfig,{show_matching_scenes:true,show_save_scene:true,shuffle_colors:true,show_live_colors:false,shared_field_resolution:320,...(mobile?{light_size:16}:{})});
    const stage=await openStage({home,width,height,dpr:1,fps:25,mobile,editor:false});
    try{
      // The video recorder freezes the clock for deterministic frame capture.
      // These are ordinary stills, so resume time for HA's async mock API
      // and requestAnimationFrame-driven preview loading.
      await stage.page.clock.resume();
      await stage.page.evaluate(()=>{const c=window.demo.card,ids=c._config.entities.filter(id=>id.startsWith('light.living_'));c._commitSelection(ids);});
      await stage.page.locator('[data-matching-scene] [data-palette-source="Stored scene colors"]').first().waitFor();
      await stage.page.waitForTimeout(350);
      await stage.still(join(dir,name+'-scenes.png'));
      await stage.page.locator('[data-save-light-scene]').click();
      await stage.page.locator('#sceneName').fill('Late night');
      await stage.page.waitForTimeout(250);await stage.still(join(dir,name+'-save.png'));
      await stage.page.locator('[data-scene-cancel]').click();
      await stage.page.locator('[data-open-palettes]').click();
      await stage.page.waitForTimeout(250);await stage.still(join(dir,name+'-palettes.png'));
      assert.deepEqual(stage.errors,[]);
    }finally{await stage.finish();}
  }
})().catch(err=>{console.error(err);process.exitCode=1});
