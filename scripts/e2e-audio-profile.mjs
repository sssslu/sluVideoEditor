// Sound on the timeline: a long clip's waveform shows loud, quiet and silent stretches in detail, the
// footer shows the project's average loudness and follows edits, and the clip context menu matches the
// loudness of the selected clips.
import {launchTestElectron,electronTestArgs} from './e2e-launch.mjs';
import {dismissToasts} from './e2e-toast-helper.mjs';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';

const root=path.resolve('.test-artifacts/audio-profile-ui');await fs.rm(root,{recursive:true,force:true});await fs.mkdir(root,{recursive:true});
const ffmpeg=path.resolve('resources/bin/ffmpeg.exe'),source=path.join(root,'source.mov');
// 14 s: loud for 6 s, 12 dB quieter for 6 s, then 2 s of silence.
execFileSync(ffmpeg,['-hide_banner','-loglevel','error','-nostdin','-y','-f','lavfi','-i','testsrc2=s=320x180:r=30:d=14','-f','lavfi','-i',"anoisesrc=color=pink:r=48000:d=14:seed=3,volume=volume='if(lt(t,6),0.8,if(lt(t,12),0.2,0))':eval=frame",'-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-ac','2','-c:a','pcm_s16le',source]);
const meter=Number(String(spawnSync(ffmpeg,['-hide_banner','-nostats','-nostdin','-i',source,'-map','0:a:0','-af','aresample=48000,aformat=channel_layouts=stereo,ebur128','-f','null','-']).stderr).match(/Integrated loudness:\s*I:\s*(-?[\d.]+)/)?.[1]);
const clip={speed:1,volume:1,fadeIn:0,fadeOut:0,opacity:1,scale:1,x:0,y:0,rotation:0,fit:'contain',flipH:false,flipV:false,brightness:0,contrast:1,saturation:1,blur:0,preset:'none',fontSize:64,fontFamily:'Malgun Gothic',color:'#ffffff',textBackground:'#171923',textStyle:'bold',align:'center',keyframes:[]};
const file=path.join(root,'sound.sluproj');
await fs.writeFile(file,JSON.stringify({version:10,id:'audio-profile',name:'sound',width:320,height:180,fps:30,background:'#08090e',media:[{id:'source',path:source,name:'source.mov',kind:'video',duration:14,width:320,height:180,fps:30,hasAudio:true,hasAlpha:false,codec:'h264'}],tracks:[{id:'video-1',name:'영상 1',type:'video',muted:false,hidden:false,locked:false}],clips:[{...clip,id:'whole',trackId:'video-1',mediaId:'source',name:'whole',start:0,in:0,duration:14}],updatedAt:new Date().toISOString()}));

const env={...process.env,SLU_USER_DATA:path.join(root,'profile'),SLU_TEST_BACKGROUND:'1'};delete env.ELECTRON_RUN_AS_NODE;
const executable=process.env.SLU_TEST_EXE?path.resolve(process.env.SLU_TEST_EXE):null;
const app=await launchTestElectron({...(executable?{executablePath:executable,args:electronTestArgs(true)}:{args:electronTestArgs()}),env,timeout:90000}),page=await app.firstWindow();
const errors=[],checks=[];page.on('pageerror',error=>errors.push(String(error)));
const project=()=>page.evaluate(()=>document.querySelector('.preview-gpu-stage').previewRuntime.project);
const check=(name,ok,detail)=>{checks.push({name,ok:!!ok,detail});assert.ok(ok,`${name}: ${JSON.stringify(detail)}`);};
const readout=async()=>Number(await page.locator('.timeline-loudness').first().getAttribute('data-loudness'));
/** Share of a clip's waveform height that the solid layer fills, averaged over a stretch of the clip
 * given as fractions of its width (single columns of noise differ by a few dB). */
const bodyAt=(id,from,to)=>page.evaluate(([id,from,to])=>{const canvas=document.querySelector(`[data-clip-id="${id}"] canvas.waveform-detailed`);if(!canvas)return -1;const first=Math.floor(canvas.width*from),last=Math.max(first+1,Math.floor(canvas.width*to)),data=canvas.getContext('2d').getImageData(first,0,last-first,canvas.height).data;let solid=0;for(let i=3;i<data.length;i+=4)if(data[i]>200)solid++;return solid/((last-first)*canvas.height);},[id,from,to]);
try{
  await page.locator('.track-lane').first().waitFor({timeout:90000});
  await app.evaluate(({dialog},target)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[target]});},file);
  await page.keyboard.press('Control+o');await page.waitForFunction(()=>document.querySelector('.preview-gpu-stage')?.previewRuntime?.project?.clips?.length===1,null,{timeout:90000});
  await page.waitForFunction(()=>Number.isFinite(Number(document.querySelector('.timeline-loudness')?.getAttribute('data-loudness'))),null,{timeout:60000});await dismissToasts(page);
  const before=await readout();
  check('the footer shows the average loudness of the timeline',Math.abs(before-meter)<.4,{readout:before,meter});
  // One long clip: the solid layer is tall where it is loud, lower where it is quiet, empty in the silence.
  await page.locator('[data-clip-id="whole"] canvas.waveform-detailed').waitFor({timeout:30000});
  const loud=await bodyAt('whole',1/14,5/14),quiet=await bodyAt('whole',7/14,11/14),silent=await bodyAt('whole',12.5/14,13.5/14);
  check('the waveform of a long clip tells loud from quiet from silent',loud>quiet+.2&&quiet>.15&&silent<.05,{loud,quiet,silent});
  // Split at 6 s, select both and match their loudness from the right-click menu.
  await page.locator('[data-clip-id="whole"]').click({position:{x:30,y:8}});await page.keyboard.press('Home');for(let i=0;i<6;i++)await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('s');await page.waitForFunction(()=>document.querySelector('.preview-gpu-stage').previewRuntime.project.clips.length===2,null,{timeout:15000});
  const ids=(await project()).clips.sort((a,b)=>a.start-b.start).map(c=>c.id);
  await page.locator('.timeline-footer').click();await page.keyboard.press('Control+a');
  await page.locator(`[data-clip-id="${ids[0]}"]`).click({button:'right',position:{x:30,y:8}});
  const item=page.locator('.timeline-context [role=menuitem]',{hasText:'음량 일정하게 맞추기'});
  check('the clip menu offers to match the loudness of the selection',(await item.innerText()).includes('선택한 2개'),await item.innerText().catch(()=>null));
  await item.click();
  await page.waitForFunction(()=>document.querySelector('.preview-gpu-stage').previewRuntime.project.clips.every(c=>Math.abs(c.volume-1)>.01),null,{timeout:120000});
  await page.waitForTimeout(500);await dismissToasts(page);
  const after=await project(),volumes=ids.map(id=>after.clips.find(c=>c.id===id).volume),matched=await readout();
  check('the quiet clip is raised far more than the loud one',volumes[1]>volumes[0]*3&&volumes[1]<8,volumes);
  check('the footer follows the edit to the target loudness',Math.abs(matched-(-16))<.8,{matched});
  const first=await bodyAt(ids[0],.15,.85),second=await bodyAt(ids[1],.1,.65);
  check('the waveforms show the clips at the same level now',Math.abs(first-second)<.08&&first>.4,{first,second});
  // One undo restores both volumes.
  await page.keyboard.press('Control+z');await page.waitForFunction(()=>document.querySelector('.preview-gpu-stage').previewRuntime.project.clips.every(c=>c.volume===1),null,{timeout:15000});
  check('one undo restores the volumes and the readout',Math.abs((await readout())-before)<.2,await readout());
  check('no page errors',!errors.length,errors);
}finally{
  await fs.writeFile(path.join(root,'results.json'),JSON.stringify({checks,errors},null,2));
  await app.close();
}
console.log(`audio profile UI: ${checks.filter(c=>c.ok).length}/${checks.length} checks passed`);
