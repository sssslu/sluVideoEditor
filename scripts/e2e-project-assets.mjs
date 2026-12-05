import {testExecutable,editorEvidence,verifyEditorBuild} from './e2e-release-evidence.mjs';
import {launchTestElectron,electronTestArgs} from './e2e-launch.mjs';
import {dismissToasts} from './e2e-toast-helper.mjs';

import {promises as fs} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

// "프로젝트 모아 저장": the project file and copies of its sources go into one folder that can be moved.
const root=path.resolve('.test-artifacts/project-assets-ui',Date.now().toString());await fs.mkdir(root,{recursive:true});
const profile=path.join(root,'profile'),env={...process.env,SLU_USER_DATA:profile,SLU_TEST_BACKGROUND:'1'};delete env.ELECTRON_RUN_AS_NODE;
const original=path.join(root,'original','clip.mp4');await fs.mkdir(path.dirname(original));await fs.copyFile(path.resolve('examples/01 - Aurora motion.mp4'),original);
const template=JSON.parse(await fs.readFile('examples/AURORA.sluproj','utf8')),input=path.join(root,'input.sluproj');
const executable=testExecutable();
const app=await launchTestElectron({executablePath:executable||undefined,args:electronTestArgs(!!executable),env,timeout:90000}),page=await app.firstWindow(),checks=[],errors=[];
page.on('pageerror',error=>errors.push(String(error)));page.on('dialog',dialog=>dialog.accept());
const current=()=>page.evaluate(()=>document.querySelector('.preview-gpu-stage').previewRuntime.project);
async function open(file){await dismissToasts(page);await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},file);await page.keyboard.press('Control+o');await page.getByText('프로젝트를 열었습니다.',{exact:true}).waitFor();await page.waitForFunction(()=>{const r=document.querySelector('.preview-gpu-stage').previewRuntime;return r.ready()&&r.renderer.hitRegions.some(h=>h.clip.id==='picture');});}
/** The mean colour of the program picture at `time`, as drawn by the preview. */
async function capture(time){
  await page.evaluate(time=>{document.querySelector('.preview-gpu-stage').previewRuntime.seek(time);},time);
  await page.waitForFunction(time=>{const r=document.querySelector('.preview-gpu-stage').previewRuntime;return Math.abs(r.evaluationTime()-time)<.00001&&r.ready();},time);
  return page.evaluate(()=>{const r=document.querySelector('.preview-gpu-stage').previewRuntime;r.snapshot();const canvas=document.createElement('canvas');canvas.width=320;canvas.height=180;const context=canvas.getContext('2d');context.drawImage(r.renderer.canvas,0,0,320,180);const pixels=context.getImageData(0,0,320,180).data,mean=[0,0,0];for(let i=0;i<320*180;i++)for(let c=0;c<3;c++)mean[c]+=pixels[i*4+c]/(320*180);return {mean,mode:r.renderer.mode};});
}
const same=(a,b,tolerance)=>a.mean.every((value,i)=>Math.abs(value-b.mean[i])<=tolerance);
async function waitJob(id){await page.waitForFunction(id=>window.assetJobs.some(e=>e.id===id&&e.status!=='running'),id,{timeout:120000});return page.evaluate(id=>window.assetJobs.find(e=>e.id===id&&e.status!=='running'),id);}
try{
  const evidence=await editorEvidence(app,import.meta.url);
  await page.locator('.preview-gpu-stage').waitFor({state:'attached'});await page.evaluate(()=>{window.assetJobs=[];window.studio.onJob(e=>window.assetJobs.push(e));});
  const [asset]=await page.evaluate(paths=>window.studio.importMedia(paths),[original]);
  const fixture={...template,version:10,id:'project-assets-ui',name:'input',width:320,height:180,fps:30,media:[asset],clips:[{...template.clips.find(c=>c.mediaId),id:'picture',mediaId:asset.id,trackId:'video-1',start:0,in:1,duration:2,fadeIn:0,fadeOut:0,volume:0}],tracks:template.tracks.map(t=>({...t,locked:false}))};
  await fs.writeFile(input,JSON.stringify(fixture));await open(input);
  const before=await current(),baseline=await capture(1),folder=path.join(root,'collected');await fs.mkdir(folder);const output=path.join(folder,'edit.sluproj');
  assert.ok(baseline.mean.some(value=>value>8),'The fixture picture is not black');
  await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},output);
  await dismissToasts(page);await page.getByRole('button',{name:'프로젝트',exact:true}).click();await page.getByRole('button',{name:'프로젝트 모아 저장',exact:true}).click();
  await page.waitForFunction(()=>window.assetJobs.some(e=>e.type==='collect'&&e.status!=='running'));
  const completed=await page.evaluate(()=>window.assetJobs.find(e=>e.type==='collect'&&e.status!=='running'));assert.equal(completed.status,'complete',completed.message);await page.getByText('프로젝트와 원본 파일을 모아 저장했습니다.',{exact:true}).first().waitFor();
  const collected=JSON.parse(await fs.readFile(output,'utf8'));assert.equal(collected.fileReferences.length,collected.media.length);assert.ok(collected.fileReferences.every(r=>r.kind==='media'&&r.relativePath));assert.deepEqual((await current()).clips,before.clips);assert.equal((await current()).media[0].path,before.media[0].path);
  checks.push('File menu collects the sources with a completion event, without replacing the active edit session');
  const moved=path.join(root,'moved');await fs.cp(folder,moved,{recursive:true});const movedFile=path.join(moved,'edit.sluproj');await open(movedFile);
  const reopened=await current();assert.ok(reopened.media.every(m=>m.path.startsWith(moved+path.sep)));assert.notEqual(reopened.media[0].sourceRevision,before.media[0].sourceRevision);assert.deepEqual(reopened.clips,before.clips);
  const after=await capture(1);assert.equal(after.mode,baseline.mode);assert.ok(same(after,baseline,.5),JSON.stringify({after,baseline}));
  checks.push('Opening a moved collection prefers its copied sources while the originals still exist, and shows the same picture');
  await page.keyboard.press('Control+s');await page.getByText('프로젝트를 저장했습니다.',{exact:true}).waitFor();const resaved=JSON.parse(await fs.readFile(movedFile,'utf8'));assert.ok(resaved.media.every(m=>m.path.startsWith(moved+path.sep)));assert.ok(resaved.fileReferences.every(r=>r.kind==='media'&&r.relativePath));
  await open(movedFile);const twice=await capture(1);assert.ok(same(twice,baseline,.5));
  checks.push('A regular save keeps the references to the copied sources and survives another reopen');
  const video=path.join(root,'collected-output.mp4');await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},video);
  const job=await page.evaluate(()=>window.studio.exportProject(document.querySelector('.preview-gpu-stage').previewRuntime.project,{format:'mp4',codec:'h264',encoder:'cpu',quality:'high',width:320,height:180,fps:30}));const exported=await waitJob(job.jobId);assert.equal(exported.status,'complete',exported.message);
  const raw=(await promisify(execFile)(path.resolve('resources/bin/ffmpeg.exe'),['-v','error','-i',video,'-an','-pix_fmt','rgb24','-fps_mode','passthrough','-f','rawvideo','pipe:1'],{encoding:'buffer',windowsHide:true,maxBuffer:32*1024*1024})).stdout;assert.equal(raw.length,60*320*180*3);
  for(const frame of [0,30,59]){let sum=0;for(let i=0;i<320*180*3;i++)sum+=raw[frame*320*180*3+i];assert.ok(sum/(320*180*3)>8,`frame ${frame} of the moved project's output is black`);}
  checks.push('The moved project exports 60 frames of picture from its copied source');
  await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},movedFile);
  const ordered=await page.evaluate(async file=>{const p=document.querySelector('.preview-gpu-stage').previewRuntime.project,job=await window.studio.collectProject({...p,name:'earlier collection'});await window.studio.saveProject({...p,name:'latest manual save'},file);return job.jobId;},movedFile);assert.equal((await waitJob(ordered)).status,'complete');assert.equal(JSON.parse(await fs.readFile(movedFile,'utf8')).name,'latest manual save');
  checks.push('A later manual save waits for the whole collection and wins publication to the same destination');
  const cancelled=path.join(root,'cancelled.sluproj');await fs.writeFile(cancelled,'previous project remains');await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},cancelled);
  const cancelledId=await page.evaluate(async()=>{const job=await window.studio.collectProject(document.querySelector('.preview-gpu-stage').previewRuntime.project);await window.studio.cancelJob(job.jobId);return job.jobId;});assert.equal((await waitJob(cancelledId)).status,'cancelled');assert.equal(await fs.readFile(cancelled,'utf8'),'previous project remains');
  checks.push('Collection cancellation preserves the previous destination project');
  assert.deepEqual(errors,[]);await verifyEditorBuild(evidence);await fs.writeFile(path.join(root,'results.json'),JSON.stringify({...evidence,checks,errors,baseline,after,video},null,2));await fs.writeFile('.test-artifacts/project-assets-ui-current.txt',root);console.log(JSON.stringify({checks:checks.length,errors,root}));
}finally{await app.close();}
