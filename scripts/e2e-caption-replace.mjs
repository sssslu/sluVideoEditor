// Run inside scripts/quiet-desktop.mjs's owned desktop, with node --import tsx.
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {newClip,newProject} from '../shared/project.ts';
import {defaultCaptionStyle} from '../shared/captions.ts';
import {assertProject} from '../shared/validation.ts';
import {launchTestElectron,electronTestArgs,assertQuietDialogs,captureElectron} from './e2e-launch.mjs';
import {dismissToasts} from './e2e-toast-helper.mjs';

const development=process.env.SLU_TEST_DEVELOPMENT==='1';
assert.ok(!process.env.SLU_DEV_URL,'This suite verifies the built renderer, never a development server');
const proof=development?undefined:await import('./e2e-release-evidence.mjs');
const root=path.resolve('.test-artifacts/caption-replace-ui');await fs.mkdir(root,{recursive:true});
const work=await fs.mkdtemp(path.join(root,development?'development-':'verified-')),profile=path.join(work,'profile');
const executable=process.env.SLU_TEST_EXE?path.resolve(process.env.SLU_TEST_EXE):null;
const env={...process.env,SLU_USER_DATA:profile};delete env.ELECTRON_RUN_AS_NODE;
const app=await launchTestElectron({...(executable?{executablePath:executable}:{}),args:electronTestArgs(!!executable),env,timeout:90000});
const page=await app.firstWindow(),checks=[],errors=[];page.on('pageerror',error=>errors.push(String(error)));
const state=()=>page.evaluate(()=>structuredClone(document.querySelector('.preview-gpu-stage').previewRuntime.project));
let evidence;
async function open(project,name){
  assertProject(project);const file=path.join(work,`${name}.sluproj`);await fs.writeFile(file,JSON.stringify(project));
  await dismissToasts(page);await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},file);
  await page.getByRole('button',{name:'프로그램',exact:true}).click();await page.keyboard.press('Control+o');
  await page.getByText('프로젝트를 열었습니다.',{exact:true}).waitFor();
  await page.waitForFunction(id=>document.querySelector('.preview-gpu-stage').previewRuntime.project.id===id,project.id);
  await dismissToasts(page);
}
try{
  await page.getByRole('button',{name:'가져오기',exact:true}).first().waitFor();await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1100,720));
  evidence=proof?await proof.editorEvidence(app,import.meta.url):{scope:'Development regression against current built renderer; no release build receipt claim',version:JSON.parse(await fs.readFile('package.json','utf8')).version};

  const textTrack={id:'replace-text',name:'자막',type:'text',locked:false,hidden:false,muted:false},lockedTrack={id:'replace-locked',name:'잠긴 자막',type:'text',locked:true,hidden:true,muted:false};
  const seed={...newClip(textTrack.id),captionStyle:defaultCaptionStyle(),text:'새로 새로',duration:2,captionWords:[{from:0,to:2,start:0,end:.8,timing:'measured'},{from:3,to:5,start:1,end:1.8,timing:'measured'}]};
  const replacementFixture={...newProject(),id:'caption-replace-regression',width:640,height:360,tracks:[textTrack,lockedTrack],clips:[{...seed,id:'replace-a'},{...seed,id:'replace-b',start:2,text:'새로',captionWords:[{from:0,to:2,start:0,end:1,timing:'manual'}]},{...seed,id:'replace-lock',trackId:lockedTrack.id,text:'새로 잠금전용',captionWords:undefined}]};
  await open(replacementFixture,'replacement');const original=(await state()).clips;
  await page.getByRole('button',{name:'자막',exact:true}).first().click();await page.locator('.caption-replace > summary').click();
  await page.getByLabel('찾을 자막 내용',{exact:true}).fill('새로');await page.getByLabel('바꿀 자막 내용',{exact:true}).fill('바뀜');await page.getByRole('button',{name:'전체 바꾸기',exact:true}).click();
  await page.getByText('2개 자막의 3곳을 바꿨습니다. 잠긴 트랙 1곳은 제외했습니다.',{exact:true}).waitFor();
  const changed=(await state()).clips;assert.equal(changed[0].text,'바뀜 바뀜');assert.equal(changed[1].text,'바뀜');assert.equal(changed[0].captionWords,undefined);assert.equal(changed[1].captionWords,undefined);assert.deepEqual(changed[2],original[2]);
  await page.getByRole('button',{name:'프로그램',exact:true}).click();await page.keyboard.press('Control+z');await page.waitForFunction(()=>document.querySelector('.preview-gpu-stage').previewRuntime.project.clips[0].text==='새로 새로');assert.deepEqual((await state()).clips,original);
  await page.getByLabel('찾을 자막 내용',{exact:true}).fill('없는 내용');await page.getByRole('button',{name:'전체 바꾸기',exact:true}).click();await page.getByText('일치하는 내용이 없습니다.',{exact:true}).waitFor();assert.deepEqual((await state()).clips,original);
  await page.getByRole('button',{name:'프로그램',exact:true}).click();await page.keyboard.press('Control+Shift+z');await page.waitForFunction(()=>document.querySelector('.preview-gpu-stage').previewRuntime.project.clips[0].text==='바뀜 바뀜');assert.deepEqual((await state()).clips,changed);
  await page.getByLabel('찾을 자막 내용',{exact:true}).fill('잠금전용');await page.getByRole('button',{name:'전체 바꾸기',exact:true}).click();await page.getByText('일치하는 내용이 모두 잠긴 트랙에 있습니다.',{exact:true}).waitFor();assert.deepEqual((await state()).clips,changed);
  checks.push('Literal replacement changes all unlocked matches, invalidates only changed caption words, restores everything in one Undo, and no-match/locked-only operations preserve history and content');
  assert.deepEqual(errors,[]);const quiet=await assertQuietDialogs(app);if(proof)await proof.verifyEditorBuild(evidence);await captureElectron(app,{path:path.join(work,'final.png')});
  const sourceHashes={...evidence.sourceHashes};for(const file of ['src/CaptionReplace.tsx','src/captions/replace.ts','scripts/e2e-caption-replace.mjs'])sourceHashes[file]=createHash('sha256').update(await fs.readFile(file)).digest('hex');
  const result={...evidence,development,passed:true,completedAt:new Date().toISOString(),work,checks,errors,sourceHashes,quiet};await fs.writeFile(path.join(work,'results.json'),JSON.stringify(result,null,2));await fs.writeFile(path.join(root,development?'development-results.json':'results.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({work,checks}));
}catch(error){await captureElectron(app,{path:path.join(work,'failure.png')}).catch(()=>{});await fs.writeFile(path.join(work,'failure.json'),JSON.stringify({evidence,checks,errors,error:String(error),stack:error?.stack},null,2));throw error;}finally{await app.close();}
