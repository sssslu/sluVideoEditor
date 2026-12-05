import {promises as fs,createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import {validateBuildReceipt,validatePackagedBuild} from './build-receipt.mjs';

export const testExecutable=()=>process.env.SLU_TEST_EXE?path.resolve(process.env.SLU_TEST_EXE):null;
export async function hashFile(file){const hash=createHash('sha256');for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest('hex');}
async function sourceFiles(directory){
  const files=[];
  for(const entry of (await fs.readdir(directory,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
    const file=path.join(directory,entry.name).replaceAll('\\','/');
    if(entry.isDirectory())files.push(...await sourceFiles(file));else if(entry.isFile())files.push(file);
  }
  return files;
}
// This module is imported before any test launches Electron. Retain the
// verified build and entry script so a later edit/rebuild cannot label an
// already-running application with the new files' hashes.
const workspace=path.resolve(fileURLToPath(new URL('..',import.meta.url)));
const initialBuildReceipt=await validateBuildReceipt(workspace);
const initialScript=process.argv[1]?path.resolve(process.argv[1]):null;
const initialScriptHash=initialScript?await hashFile(initialScript):null;
const initialExecutable=testExecutable();
const initialAsar=initialExecutable?path.join(path.dirname(initialExecutable),'resources','app.asar'):null;
const initialExeHash=initialExecutable?await hashFile(initialExecutable):null;
const initialAsarHash=initialAsar?await hashFile(initialAsar):null;
if(initialAsar)await validatePackagedBuild(initialAsar,initialBuildReceipt);

export async function verifyEditorBuild(evidence){
  const current=await validateBuildReceipt(workspace);
  assert.equal(current.contentId,initialBuildReceipt.contentId,'Build changed during editor verification');
  assert.equal(evidence.buildReceiptId,current.contentId,'Editor evidence belongs to another build');
  for(const [file,digest] of Object.entries(evidence.sourceHashes)){
    assert.equal(await hashFile(file),digest,`Source changed during editor verification: ${file}`);
  }
  if(evidence.executable){
    assert.equal(evidence.executable,initialExecutable);
    assert.equal(evidence.exeSha256,initialExeHash);
    assert.equal(evidence.asarSha256,initialAsarHash);
    assert.equal(await hashFile(initialExecutable),initialExeHash,'Executable changed during verification');
    assert.equal(await hashFile(initialAsar),initialAsarHash,'Packaged application changed during verification');
    await validatePackagedBuild(initialAsar,current);
  }
}
export async function editorEvidence(app,script){
  const executable=testExecutable(),version=JSON.parse(await fs.readFile('package.json','utf8')).version;
  const runtime=await app.evaluate(({app,BrowserWindow})=>({version:app.getVersion(),executable:process.execPath,resources:process.resourcesPath,packaged:app.isPackaged,argv:process.argv,frameRateLimitDisabled:app.commandLine.hasSwitch('disable-frame-rate-limit'),hidden:BrowserWindow.getAllWindows().every(w=>!w.isVisible())}));
  assert.equal(runtime.version,version);assert.equal(runtime.packaged,!!executable);assert.equal(runtime.hidden,true);
  if(executable)assert.equal(path.resolve(runtime.executable),executable);
  const sourceHashes={};
  for(const file of ['package.json','package-lock.json','scripts/e2e-launch.mjs','scripts/e2e-release-evidence.mjs',path.relative('.',fileURLToPath(script)).replaceAll('\\','/'),...await sourceFiles('electron'),...await sourceFiles('shared'),...await sourceFiles('src')])sourceHashes[file]=await hashFile(file);
  const entry=path.resolve(fileURLToPath(script));
  assert.equal(entry,initialScript,'Capture editor evidence from the launched test entry point');
  assert.equal(await hashFile(entry),initialScriptHash,'Test script changed after its launch');
  const evidence={version,executable,runtime,sourceHashes,buildReceiptId:initialBuildReceipt.contentId,asarSha256:executable?await hashFile(path.join(runtime.resources,'app.asar')):null,exeSha256:executable?await hashFile(executable):null};
  await verifyEditorBuild(evidence);
  return evidence;
}
