// A clip dragged off a packed track and back to the hole it left must fit again without pixel-exact
// aim: anywhere its middle is over the hole. Dropped with its middle over a neighbour it still stacks
// on another track. (Before the fix a drop a few pixels off, or a snap to the far edge of a short
// neighbour, counted as an overlap and the clip "would not go back".)
import {launchTestElectron,electronTestArgs} from './e2e-launch.mjs';
import {dismissToasts} from './e2e-toast-helper.mjs';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';

const root=path.resolve('.test-artifacts/track-return-ui');await fs.rm(root,{recursive:true,force:true});await fs.mkdir(root,{recursive:true});
const source=path.join(root,'source.mp4');
execFileSync(path.resolve('resources/bin/ffmpeg.exe'),['-hide_banner','-loglevel','error','-nostdin','-y','-f','lavfi','-i','testsrc2=s=320x180:r=30:d=12','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p',source]);
// Five cuts packed end to end; the third (2.5 s) sits between a short (1 s) and a long (3 s) neighbour.
const lengths=[3,1,2.5,3,2.5],clip={speed:1,volume:1,fadeIn:0,fadeOut:0,opacity:1,scale:1,x:0,y:0,rotation:0,fit:'contain',flipH:false,flipV:false,brightness:0,contrast:1,saturation:1,blur:0,preset:'none',fontSize:64,fontFamily:'Malgun Gothic',color:'#ffffff',textBackground:'#171923',textStyle:'bold',align:'center',keyframes:[]};
let at=0;const clips=lengths.map((duration,index)=>{const c={...clip,id:`cut-${index}`,trackId:'video-1',mediaId:'source',name:`cut ${index}`,start:at,in:at,duration};at+=duration;return c;});
const file=path.join(root,'packed.sluproj');
await fs.writeFile(file,JSON.stringify({version:10,id:'track-return',name:'packed',width:320,height:180,fps:30,background:'#08090e',media:[{id:'source',path:source,name:'source.mp4',kind:'video',duration:12,width:320,height:180,fps:30,hasAudio:false,hasAlpha:false,codec:'h264'}],tracks:[{id:'video-1',name:'영상 1',type:'video',muted:false,hidden:false,locked:false}],clips,updatedAt:new Date().toISOString()}));

const env={...process.env,SLU_USER_DATA:path.join(root,'profile'),SLU_TEST_BACKGROUND:'1'};delete env.ELECTRON_RUN_AS_NODE;
const executable=process.env.SLU_TEST_EXE?path.resolve(process.env.SLU_TEST_EXE):null;
const app=await launchTestElectron({...(executable?{executablePath:executable,args:electronTestArgs(true)}:{args:electronTestArgs()}),env,timeout:90000}),page=await app.firstWindow();
const errors=[],checks=[];page.on('pageerror',error=>errors.push(String(error)));
const project=()=>page.evaluate(()=>document.querySelector('.preview-gpu-stage').previewRuntime.project);
const check=(name,ok,detail)=>{checks.push({name,ok:!!ok,detail});assert.ok(ok,`${name}: ${JSON.stringify(detail)}`);};
const centre=async id=>{const b=await page.locator(`[data-clip-id="${id}"]`).first().boundingBox();return {x:b.x+b.width/2,y:b.y+b.height/2,width:b.width};};
const drag=async(from,to)=>{await page.mouse.move(from.x,from.y);await page.mouse.down();for(let i=1;i<=8;i++)await page.mouse.move(from.x+(to.x-from.x)*i/8,from.y+(to.y-from.y)*i/8);await page.waitForTimeout(60);await page.mouse.up();await page.waitForTimeout(200);};
const state=async()=>{const p=await project(),c=p.clips.find(c=>c.id==='cut-2');return {onHome:c.trackId==='video-1',start:c.start,tracks:p.tracks.length};};
try{
  await page.locator('.track-lane').first().waitFor({timeout:90000});
  await app.evaluate(({dialog},target)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[target]});},file);
  await page.keyboard.press('Control+o');await page.waitForFunction(()=>document.querySelector('.preview-gpu-stage')?.previewRuntime?.project?.clips?.length===5,null,{timeout:90000});
  await page.waitForTimeout(800);await dismissToasts(page);
  const home=await centre('cut-2');
  const away=async()=>{await drag(await centre('cut-2'),{x:home.x,y:home.y+90});const s=await state();assert.ok(!s.onHome&&s.tracks===2,`dragging below the track makes a new track: ${JSON.stringify(s)}`);};
  // Back over the hole, landing up to 45% of the clip's width to either side: it goes back in.
  for(const fraction of [0,-.3,.3,-.45,.45]){
    await away();await drag(await centre('cut-2'),{x:home.x+fraction*home.width,y:home.y});
    const s=await state();
    check(`dropped ${Math.round(fraction*100)}% of its width off the hole, the clip goes back in`,s.onHome&&Math.abs(s.start-4)<1e-6&&s.tracks===1,s);
  }
  // With its middle over the long neighbour it is a deliberate overlap: it stacks on another track.
  await away();await drag(await centre('cut-2'),{x:home.x+.8*home.width,y:home.y});
  const stacked=await state();
  check('dropped with its middle over a neighbour, the clip stacks on another track',!stacked.onHome&&stacked.tracks===2,stacked);
  check('no page errors',!errors.length,errors);
}finally{
  await fs.writeFile(path.join(root,'results.json'),JSON.stringify({checks,errors},null,2));
  await app.close();
}
console.log(`track return UI: ${checks.filter(c=>c.ok).length}/${checks.length} checks passed`);
