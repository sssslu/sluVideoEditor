import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs,writeFileSync} from 'node:fs';
import path from 'node:path';
import {newProject,newClip} from '../shared/project';
import {assertProject} from '../shared/validation';
import {pruneProjectFiles} from '../shared/project-files';
import {readSourceRevision} from '../electron/source-revision';
import {readProject} from '../electron/project-store';
import {saveProjectWithAssets,resolveProjectAssets,relocateProjectSources} from '../electron/project-assets';
import {FileDigests,relativeAsset,publishAsset} from '../electron/file-digest';
import {textCaptionStyle} from '../shared/captions';

const root=path.resolve('.test-artifacts/project-assets');

test('ordinary and collected saves preserve format10 HSL and both caption font choices',async()=>{
  const {dir,project}=await fixture();
  project.clips[0].colorGrade={enabled:true,intensity:1,hsl:{red:{hue:10,saturation:.2,lightness:-.1}}};
  project.clips.push({...newClip('text-1'),captionStyle:textCaptionStyle('bold')});
  project.clips.push({...newClip('text-1'),captionStyle:textCaptionStyle('minimal')});
  const before=JSON.stringify(project);
  for(const collect of [false,true]) {
    const file=path.join(dir,collect?'format10-collected.sluproj':'format10-ordinary.sluproj');
    await saveProjectWithAssets(project,file,{collect});
    const saved=await readProject(file);
    assert.equal(JSON.parse(await fs.readFile(file,'utf8')).version,10);
    assert.deepEqual(saved.clips,JSON.parse(JSON.stringify(project.clips)));
    assertProject(saved);
  }
  assert.equal(JSON.stringify(project),before);
});
async function fixture(){
  await fs.mkdir(root,{recursive:true});const dir=await fs.mkdtemp(path.join(root,'case-')),source=path.join(dir,'original.mp4'),image=path.join(dir,'marker.png');
  await fs.writeFile(source,Buffer.alloc(5*1024*1024,37));await fs.writeFile(image,Buffer.from('image fixture'));
  const media={id:'source-media',name:'original.mp4',path:source,kind:'video' as const,duration:2,width:160,height:90,fps:30,hasAudio:false,sourceRevision:await readSourceRevision(source)};
  const marker={...media,id:'marker-media',name:'marker.png',path:image,kind:'image' as const,duration:0,width:20,height:20,sourceRevision:await readSourceRevision(image)};
  const project=newProject();project.width=320;project.height=180;project.media=[media,marker];project.clips=[{...newClip('video-1',media),id:'source',duration:2},{...newClip('video-1',marker),id:'target',duration:2}];
  return {dir,project};
}
test('an ordinary save leaves the sources where they are and records no copies',async()=>{
  const {dir,project}=await fixture(),file=path.join(dir,'ordinary.sluproj'),before=JSON.stringify(project);
  const saved=await saveProjectWithAssets(project,file);assert.equal(JSON.stringify(project),before);
  assert.deepEqual(saved.media.map(m=>m.path),project.media.map(m=>m.path));assert.equal(saved.fileReferences,undefined);
  const opened=await resolveProjectAssets(await readProject(file),file);assert.deepEqual(opened.media.map(m=>m.path),project.media.map(m=>m.path));
});
test('collected project prefers its own assets, survives a second folder move and keeps them through a later ordinary save',async()=>{
  const {dir,project}=await fixture(),folder=path.join(dir,'collection');await fs.mkdir(folder);const file=path.join(folder,'edit.sluproj');
  const saved=await saveProjectWithAssets(project,file,{collect:true});assert.equal(saved.fileReferences?.length,2);assert.ok(saved.fileReferences!.every(r=>r.relativePath));assert.notEqual(saved.media[0].path,project.media[0].path);assert.notEqual(saved.media[0].sourceRevision,project.media[0].sourceRevision);
  assert.deepEqual(await fs.readFile(saved.media[0].path),await fs.readFile(project.media[0].path));
  const moved=path.join(dir,'moved');await fs.cp(folder,moved,{recursive:true});const movedFile=path.join(moved,'renamed.sluproj');await fs.copyFile(path.join(moved,'edit.sluproj'),movedFile);
  const opened=await resolveProjectAssets(await readProject(movedFile),movedFile);assert.ok(opened.media.every(m=>m.path.startsWith(moved+path.sep)));
  assert.equal(opened.media[0].sourceRevision,await readSourceRevision(opened.media[0].path));assert.equal(opened.fileReferences!.find(r=>r.id===opened.media[0].id)!.revision,opened.media[0].sourceRevision);
  // A later regular save retains the local media references, so the moved folder stays portable.
  const again=await saveProjectWithAssets(opened,movedFile);assert.equal(again.fileReferences!.filter(r=>r.kind==='media'&&r.relativePath).length,2);
  assertProject(again);
});
test('same filename and size with changed bytes cannot stand in for the recorded source',async()=>{
  const {dir,project}=await fixture(),folder=path.join(dir,'collection');await fs.mkdir(folder);const file=path.join(folder,'edit.sluproj'),saved=await saveProjectWithAssets(project,file,{collect:true}),id=project.media[0].id;
  const replacement=path.join(dir,'replacement.mp4');await fs.writeFile(replacement,Buffer.alloc(5*1024*1024,38));
  const changed=await relocateProjectSources(saved,new Map([[id,replacement]]));
  assert.equal(changed.media[0].path,replacement);assert.equal(changed.media[0].sourceRevision,saved.media[0].sourceRevision);assert.deepEqual(changed.fileReferences,saved.fileReferences);
  const identical=path.join(dir,'identical.mp4');await fs.copyFile(project.media[0].path,identical);const matched=await relocateProjectSources(saved,new Map([[id,identical]]));
  assert.equal(matched.media[0].sourceRevision,await readSourceRevision(identical));assert.equal(matched.fileReferences!.find(r=>r.id===id)!.revision,matched.media[0].sourceRevision);
});
test('copy cancellation and concurrent source replacement preserve the previous project',async()=>{
  for(const mutation of ['cancel','replace']){const {dir,project}=await fixture(),file=path.join(dir,'edit.sluproj');await fs.writeFile(file,'previous complete project');const controller=new AbortController();let triggered=false;
    await assert.rejects(saveProjectWithAssets(project,file,{collect:true,signal:controller.signal,progress:(_value,message)=>{if(!triggered&&message.includes('복사 중')){triggered=true;if(mutation==='cancel')controller.abort();else writeFileSync(project.media[0].path,Buffer.alloc(5*1024*1024,41));}}}));
    assert.ok(triggered);assert.equal(await fs.readFile(file,'utf8'),'previous complete project');assert.ok((await fs.readdir(path.join(dir,'edit.slu-data'))).every(n=>!n.endsWith('.tmp')));
  }
});
test('same-basename assets remain distinct and corrupt content-addressed files are never overwritten',async()=>{
  const {dir,project}=await fixture(),other=path.join(dir,'other');await fs.mkdir(other);const sameName=path.join(other,'original.mp4');await fs.writeFile(sameName,'different original');project.media.push({...project.media[0],id:'other',path:sameName,sourceRevision:await readSourceRevision(sameName)});
  const file=path.join(dir,'edit.sluproj'),saved=await saveProjectWithAssets(project,file,{collect:true});assert.notEqual(saved.media[0].path,saved.media[2].path);assert.equal(await fs.readFile(saved.media[2].path,'utf8'),'different original');
  await fs.writeFile(saved.media[0].path,'corrupt existing asset');const again=await saveProjectWithAssets(project,file,{collect:true});assert.notEqual(again.media[0].path,saved.media[0].path);assert.equal(await fs.readFile(saved.media[0].path,'utf8'),'corrupt existing asset');assert.equal((await fs.stat(again.media[0].path)).size,5*1024*1024);
});
test('relative path validation and junction containment cannot escape the project folder',async()=>{
  const {dir,project}=await fixture(),file=path.join(dir,'edit.sluproj'),saved=await saveProjectWithAssets(project,file,{collect:true});
  for(const value of ['../outside','/absolute','a\\b','C:/outside','a//b','a/../b','a/NUL.mp4','a/end.']){const invalid=structuredClone(saved);invalid.fileReferences![0].relativePath=value;assert.throws(()=>assertProject(invalid));}
  const outside=await fs.mkdtemp(path.join(root,'outside-'));await fs.writeFile(path.join(outside,'video.mp4'),'outside');await fs.symlink(outside,path.join(dir,'junction'),process.platform==='win32'?'junction':'dir');await assert.rejects(relativeAsset(file,'junction/video.mp4'),/폴더 밖/);
  const pruned=pruneProjectFiles({...saved,clips:[],media:[]});assert.equal(pruned.fileReferences,undefined);assertProject(pruned);
});
test('hash cache detects same-length replacements and file changes during streamed reads',async()=>{
  const {project}=await fixture(),file=project.media[0].path,cache=new FileDigests(),first=await cache.read(file);assert.deepEqual(await cache.read(file),first);
  await fs.writeFile(file,Buffer.alloc(5*1024*1024,42));const second=await cache.read(file);assert.notEqual(first.sha256,second.sha256);assert.notEqual(first.revision,second.revision);
  let changed=false;await assert.rejects(cache.read(file,undefined,()=>{if(!changed){changed=true;writeFileSync(file,Buffer.alloc(5*1024*1024,43));}},true),/변경/);
});
test('exclusive publication on filesystems without hard links verifies complete copies and never replaces an existing file',async()=>{
  const {dir,project}=await fixture(),source=project.media[0].path,destination=path.join(dir,'published.mp4'),originalLink=fs.link;
  fs.link=async()=>{throw Object.assign(new Error('No hard links on this drive'),{code:'ENOTSUP'});};
  try{
    await publishAsset(source,destination);assert.deepEqual(await fs.readFile(destination),await fs.readFile(source));
    await fs.writeFile(destination,'do not replace');await assert.rejects(publishAsset(source,destination),{code:'EEXIST'});assert.equal(await fs.readFile(destination,'utf8'),'do not replace');
    const aborted=new AbortController();fs.link=async()=>{aborted.abort();throw Object.assign(new Error('No hard links'),{code:'ENOTSUP'});};
    const incomplete=path.join(dir,'cancelled-copy.mp4');await assert.rejects(publishAsset(source,incomplete,aborted.signal),{name:'AbortError'});await assert.rejects(fs.stat(incomplete),{code:'ENOENT'});
  }finally{fs.link=originalLink;}
});
test('saving through a project directory alias writes contained relative references',async()=>{
  const {dir,project}=await fixture(),actual=path.join(dir,'actual');await fs.mkdir(actual);const alias=path.join(dir,'alias');await fs.symlink(actual,alias,process.platform==='win32'?'junction':'dir');
  const file=path.join(alias,'edit.sluproj'),saved=await saveProjectWithAssets(project,file,{collect:true});assert.ok(saved.fileReferences!.every(r=>r.relativePath?.startsWith('edit.slu-data/')));
  const opened=await resolveProjectAssets(await readProject(file),file);assertProject(opened);for(const media of opened.media)assert.ok((await fs.stat(media.path)).isFile());
});
test('an ordinary save with an offline source keeps the edits and its recorded identity; collection refuses an incomplete bundle',async()=>{
  const {dir,project}=await fixture(),folder=path.join(dir,'bundle');await fs.mkdir(folder);const file=path.join(folder,'offline.sluproj'),collected=await saveProjectWithAssets(project,file,{collect:true}),id=collected.media[0].id;
  await fs.rename(collected.media[0].path,collected.media[0].path+'.offline');
  const saved=await saveProjectWithAssets({...collected,name:'offline edits'},file);assert.equal(saved.name,'offline edits');assert.deepEqual(saved.clips,collected.clips);
  const recorded=collected.fileReferences!.find(r=>r.id===id)!,kept=saved.fileReferences!.find(r=>r.id===id)!;assert.equal(kept.sha256,recorded.sha256);assert.equal(kept.revision,recorded.revision);assert.equal(kept.relativePath,undefined);
  const previous=await fs.readFile(file);
  await assert.rejects(saveProjectWithAssets(collected,file,{collect:true}),{code:'ENOENT'});assert.deepEqual(await fs.readFile(file),previous);
});
test('project relocation rejects relative and network source paths before filesystem reads',async()=>{
  const {dir,project}=await fixture();for(const name of ['relative.mp4','\\\\server\\share\\source.mp4','https://example.com/source.mp4']){
    const invalid=structuredClone(project);invalid.media[0].path=name;await assert.rejects(resolveProjectAssets(invalid,path.join(dir,'edit.sluproj')),/로컬 파일의 절대 경로/);
    await assert.rejects(relocateProjectSources(project,new Map([[project.media[0].id,name]])),/로컬 원본 파일/);
  }
});
