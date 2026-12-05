import {installAudioProbe} from './audio-test-probe.mjs';

import {promises as fs} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {launchTestElectron,electronTestArgs,captureElectron} from './e2e-launch.mjs';
import {dismissToasts} from './e2e-toast-helper.mjs';
// The editor has no EQ panel any more. A project saved with an EQ must still
// play, copy, save and reopen as before, so the EQ here comes from a file.
const root=path.resolve('.test-artifacts/audio-eq-ui');await fs.mkdir(root,{recursive:true});const work=await fs.mkdtemp(path.join(root,'run-')),profile=path.join(work,'profile'),recovery=path.join(profile,'recovery.sluproj');
const env={...process.env,SLU_USER_DATA:profile,SLU_TEST_BACKGROUND:'1'};delete env.ELECTRON_RUN_AS_NODE;
const executable=process.env.SLU_TEST_EXE?path.resolve(process.env.SLU_TEST_EXE):null;
const app=await launchTestElectron({...(executable?{executablePath:executable,args:electronTestArgs(true)}:{args:electronTestArgs()}),env,timeout:90000}),page=await app.firstWindow(),checks=[],errors=[];
page.on('pageerror',e=>errors.push(String(e)));page.on('dialog',d=>d.accept());
const snapshot=async predicate=>{let latest;for(const start=Date.now();Date.now()-start<20000;){try{latest=JSON.parse(await fs.readFile(recovery,'utf8'));if(predicate(latest))return latest;}catch{}await new Promise(r=>setTimeout(r,75));}throw Error(`Recovery predicate timed out: ${JSON.stringify(latest?.clips)}`);};
const open=async file=>{await dismissToasts(page);await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},file);await page.keyboard.press('Control+o');await page.getByText('프로젝트를 열었습니다.',{exact:true}).waitFor();};
const program=()=>page.getByRole('button',{name:'프로그램',exact:true}).click();
const clip=p=>p.clips.find(c=>c.id==='eq-audio-clip');
const loaded=id=>page.waitForFunction(id=>{const r=document.querySelector('.preview-gpu-stage').previewRuntime;return r.project.id===id&&!!r.nodes.get('eq-audio-clip')?.eq;},id);
const level=expected=>page.waitForFunction(expected=>Math.abs(window.__audioLevels()[0].peak-expected)<.25,expected);
// Six bands as the removed editor stored them, with +6 dB at 1 kHz on band 3.
const eq={enabled:true,output:0,bands:[{type:'highpass',enabled:false,frequency:80,gain:0,q:Math.SQRT1_2},{type:'lowshelf',enabled:true,frequency:120,gain:0,q:Math.SQRT1_2},{type:'peaking',enabled:true,frequency:1000,gain:6,q:1},{type:'peaking',enabled:true,frequency:2500,gain:0,q:1},{type:'highshelf',enabled:true,frequency:8000,gain:0,q:Math.SQRT1_2},{type:'lowpass',enabled:false,frequency:16000,gain:0,q:Math.SQRT1_2}]};
try{
  await page.getByRole('button',{name:'가져오기',exact:true}).first().waitFor();await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1520,980));const system=await page.evaluate(()=>window.studio.getSystemInfo());assert.equal(system.version,JSON.parse(await fs.readFile('package.json','utf8')).version);
  const plain=JSON.parse(await fs.readFile('.test-artifacts/audio-fixture/fixture.sluproj','utf8'));assert.equal(clip(plain).audioEQ,undefined);
  const treated={...plain,id:'audio-fixture-eq',clips:plain.clips.map(c=>c.id==='eq-audio-clip'?{...c,audioEQ:eq}:c)},treatedFile=path.join(work,'eq.sluproj');await fs.writeFile(treatedFile,JSON.stringify(treated));
  await open(path.resolve('.test-artifacts/audio-fixture/fixture.sluproj'));await page.getByTitle('미리보기 소리 끄기',{exact:true}).click();await loaded(plain.id);
  const reference=JSON.parse(await fs.readFile('.test-artifacts/audio-eq/reference.json','utf8'));
  reference.inputData=(await fs.readFile(reference.input)).toString('base64');for(const item of reference.cases)item.expectedData=(await fs.readFile(item.expected)).toString('base64');
  const parity=await page.evaluate(async reference=>{
    const runtime=document.querySelector('.preview-gpu-stage').previewRuntime;const EQ=runtime.nodes.get('eq-audio-clip').eq.constructor;
    const read=data=>new Float32Array(Uint8Array.from(atob(data),c=>c.charCodeAt(0)).buffer);const raw=read(reference.inputData),reports=[];
    for(const item of reference.cases){const ctx=new OfflineAudioContext(2,reference.frames,reference.rate),source=ctx.createBufferSource(),buffer=ctx.createBuffer(2,reference.frames,reference.rate);for(let c=0;c<2;c++){const data=buffer.getChannelData(c);for(let i=0;i<data.length;i++)data[i]=raw[2*i+c];}source.buffer=buffer;const eq=new EQ(ctx,source,ctx.destination,item.eq);source.start();const actual=await ctx.startRendering(),expected=read(item.expectedData);eq.dispose();let max=0,sum=0;for(let c=0;c<2;c++)for(let i=0;i<actual.length;i++){const d=Math.abs(actual.getChannelData(c)[i]-expected[2*i+c]);max=Math.max(max,d);sum+=d;}reports.push({name:item.name,max,mean:sum/expected.length,frames:actual.length,channels:actual.numberOfChannels});}
    return reports;
  },reference);assert.equal(parity.length,8);assert.ok(parity.every(r=>r.max<2e-6),JSON.stringify(parity));checks.push('Actual bundled native EQ graph matches export reference PCM for all filter types, six-band chain, bypass and flat');
  await installAudioProbe(page);await program();await page.keyboard.press('Home');await page.keyboard.press('Space');await level(-6.0206);await page.keyboard.press('Space');checks.push('A clip without an EQ plays at the level of its source');
  await open(treatedFile);await loaded(treated.id);await program();await page.keyboard.press('Home');await page.keyboard.press('Space');await level(-.0206);checks.push('An EQ stored in a project file raises real stereo playback by the expected 6 dB');
  const churn=await page.evaluate(async()=>{const r=document.querySelector('.preview-gpu-stage').previewRuntime,node=r.nodes.get('eq-audio-clip'),eq=node.eq,original=node.clip.audioEQ;let maximum=0;for(let i=0;i<100;i++){eq.set({...original,output:(i%36)-18});maximum=Math.max(maximum,eq.current.nodes.length+(eq.outgoing?.nodes.length||0));}eq.set(original);await new Promise(resolve=>setTimeout(resolve,240));return {maximum,pending:!!eq.pending,outgoing:!!eq.outgoing,gain:eq.current.level,expected:10**(original.output/20)};});assert.ok(churn.maximum<=14);assert.equal(churn.pending,false);assert.equal(churn.outgoing,false);assert.equal(churn.gain,churn.expected);checks.push('100 rapid realtime changes keep at most two filter chains and settle to the newest one');
  await level(-.0206);await program();await page.keyboard.press('Space');
  await page.locator('[data-clip-id="eq-audio-clip"]').click();await page.getByLabel('볼륨',{exact:true}).waitFor();assert.equal(await page.locator('.audio-eq-editor').count(),0);assert.equal(await page.getByLabel('EQ 사용',{exact:true}).count(),0);
  await page.locator('.inspector').getByRole('button',{name:'음소거',exact:true}).click();let p=await snapshot(p=>clip(p)?.volume===0);assert.deepEqual(clip(p).audioEQ,eq);await page.locator('.inspector').getByRole('button',{name:'음소거 해제',exact:true}).click();p=await snapshot(p=>clip(p)?.volume===1);assert.deepEqual(clip(p).audioEQ,eq);assert.equal(p.version,10);checks.push('The inspector shows volume only, and changing it keeps the stored EQ');
  const saved=path.join(work,'eq-saved.sluproj');await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},saved);await program();await page.keyboard.press('Control+Shift+s');await page.getByText('프로젝트를 저장했습니다.',{exact:true}).waitFor();const serialized=JSON.parse(await fs.readFile(saved,'utf8'));assert.equal(serialized.version,10);assert.deepEqual(clip(serialized).audioEQ,eq);
  await open(saved);await loaded(treated.id);assert.deepEqual(await page.evaluate(()=>structuredClone(document.querySelector('.preview-gpu-stage').previewRuntime.project.clips.find(c=>c.id==='eq-audio-clip').audioEQ)),eq);checks.push('Native save and reopen preserve the EQ');
  await page.locator('[data-clip-id="eq-audio-clip"]').click();await program();await page.keyboard.press('Control+c');await page.keyboard.press('Control+v');p=await snapshot(p=>p.clips.length===2);assert.deepEqual(p.clips[1].audioEQ,eq);assert.deepEqual(clip(p).audioEQ,eq);await page.keyboard.press('Control+z');await snapshot(p=>p.clips.length===1);checks.push('Clip copy/paste retains EQ and remains undoable');
  await captureElectron(app,{path:path.join(root,'eq.png')});
  const sourceFiles=['shared/audio-eq.ts','src/preview/audio-eq.ts','src/preview/runtime.ts','electron/render-audio.ts','electron/media.ts','shared/validation.ts'];const hash=async file=>createHash('sha256').update(await fs.readFile(file)).digest('hex'),sourceHashes=Object.fromEntries(await Promise.all(sourceFiles.map(async file=>[file,await hash(file)]))),asarSha256=executable?await hash(path.join(path.dirname(executable),'resources/app.asar')):null;
  assert.deepEqual(errors,[]);await fs.writeFile(path.join(root,'results.json'),JSON.stringify({version:system.version,executable,checks,errors,parity,churn,sourceHashes,asarSha256},null,2));console.log(JSON.stringify({checks,errors,parity,churn}));
}catch(error){await captureElectron(app,{path:path.join(root,'failure.png')}).catch(()=>{});console.error(await page.locator('body').innerText());throw error;}finally{await app.close();}
