import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {newClip,newProject} from '../shared/project';
import {assertProject} from '../shared/validation';
import {dropRemovedFeatures} from '../shared/legacy';
import {restoreReversal} from '../shared/processing';
import {readProject} from '../electron/project-store';
import type {MediaAsset} from '../shared/types';
import {identityLut} from './lut';

const video=(id:string):MediaAsset=>({id,name:`${id}.mp4`,path:`C:/${id}.mp4`,kind:'video',duration:20,width:1920,height:1080,fps:30,hasAudio:true});
const revision='a'.repeat(64);

/** A project as 1.18 saved it, using every feature that has since been removed. */
function oldProject(){
  const project=newProject(),original=video('original'),processed=video('processed'),reversed=video('reversed'),restacked=video('restacked');
  const binding={analysisId:'analysis',sourceClipId:'stable',source:{x:0,y:0,scale:1,rotation:0},offset:{x:0,y:0}};
  const clip=(id:string,media:MediaAsset,extra:object)=>({...newClip('video-1',media),id,duration:2,...extra});
  return {...project,media:[original,processed,reversed,restacked],
    motionPaths:[{version:1,id:'analysis',mediaId:original.id,path:'C:/motion.slutrack',sourceRevision:revision,frames:60}],
    fileReferences:[{kind:'media',id:original.id,sha256:revision,bytes:10,revision},{kind:'tracking',id:'analysis',sha256:revision,bytes:20,revision,source:{id:original.id,sha256:revision,bytes:10}}],
    clips:[
      clip('stable',processed,{stabilization:{sourceMediaId:original.id,sourceIn:3,options:{smoothing:30}}}),
      clip('cut',processed,{start:2,cutout:{sourceMediaId:original.id,sourceIn:0,quality:'portrait'}}),
      clip('sharp',processed,{start:4,enhancement:{sourceMediaId:original.id,sourceIn:0,sourceDuration:2,scale:2}}),
      {...newClip('text-1'),id:'follower',start:0,duration:2,motionBinding:binding},
      clip('backwards',reversed,{start:6,in:0,reversal:{sourceMediaId:processed.id,sourceIn:1,sourceDuration:2,derivedMediaId:reversed.id,priorStabilization:{sourceMediaId:original.id,sourceIn:3,options:{}}}}),
      clip('buried',restacked,{start:8,in:0,stabilization:{sourceMediaId:reversed.id,sourceIn:0,options:{}},reversal:{sourceMediaId:original.id,sourceIn:1,sourceDuration:2,derivedMediaId:reversed.id}}),
      clip('group',processed,{start:10,compound:{derivedMediaId:processed.id,start:0,tracks:project.tracks,clips:[clip('inner',processed,{cutout:{sourceMediaId:original.id,sourceIn:0,quality:'full'}}),{...newClip('text-1'),id:'inner-follower',duration:2,motionBinding:binding}]}}),
    ]};
}

test('a project saved with the removed features opens with its processed pictures and without their records',()=>{
  const old=oldProject(),before=JSON.stringify(old),cleaned=dropRemovedFeatures(old) as unknown as ReturnType<typeof newProject>;
  assert.equal(JSON.stringify(old),before,'the parsed file is not modified in place');
  assertProject(cleaned);
  const text=JSON.stringify(cleaned);for(const word of ['motionPaths','motionBinding','stabilization','cutout','enhancement','priorStabilization','tracking'])assert.ok(!text.includes(`"${word}"`),word);
  assert.deepEqual(cleaned.fileReferences,[{kind:'media',id:'original',sha256:revision,bytes:10,revision}]);
  // Every clip keeps the file it was already playing, and its place on the timeline.
  assert.deepEqual(cleaned.clips.map(c=>[c.id,c.mediaId,c.start]),old.clips.map(c=>[c.id,(c as {mediaId?:string}).mediaId,c.start]));
  assert.deepEqual(cleaned.clips.find(c=>c.id==='group')!.compound!.clips.map(c=>c.mediaId),['processed',undefined]);
});

test('a reversal stays undoable unless later processing was stacked on it',()=>{
  const cleaned=dropRemovedFeatures(oldProject()) as unknown as ReturnType<typeof newProject>;
  const backwards=cleaned.clips.find(c=>c.id==='backwards')!,buried=cleaned.clips.find(c=>c.id==='buried')!;
  assert.deepEqual(backwards.reversal,{sourceMediaId:'processed',sourceIn:1,sourceDuration:2,derivedMediaId:'reversed'});
  assert.equal(restoreReversal(backwards).mediaId,'processed');
  assert.equal(buried.reversal,undefined);assert.equal(buried.mediaId,'restacked');
});

test('only tracking references are dropped from a file that has nothing else to clean, and odd input is left alone',()=>{
  const plain=newProject();assert.deepEqual(dropRemovedFeatures(plain),plain);
  assert.equal(dropRemovedFeatures({...plain,fileReferences:[{kind:'tracking',id:'a'}]} as unknown as typeof plain).fileReferences,undefined);
  for(const odd of [null,7,'text',[1,2],{clips:'none'},{clips:[null,3,{reversal:5,compound:{clips:9}}]}])assert.doesNotThrow(()=>dropRemovedFeatures(odd));
  assert.deepEqual(dropRemovedFeatures({clips:[null,3]}),{clips:[null,3]});
  assert.deepEqual(dropRemovedFeatures({tracks:[null,7,{id:'a',solo:1}],colorLuts:[3,null,{id:'x'}],clips:[]}),{tracks:[null,7,{id:'a'}],colorLuts:[3,null],clips:[]});
});

test('opening an old project file cleans it in memory and leaves the file as it was',async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'slu-legacy-')),file=path.join(directory,'old.sluproj'),content=JSON.stringify(oldProject());
  await writeFile(file,content);
  const opened=await readProject(file);assertProject(opened);
  assert.equal((opened as unknown as {motionPaths?:unknown}).motionPaths,undefined);assert.equal(opened.clips.length,7);
  assert.equal(await readFile(file,'utf8'),content);
});

test('markers, track solo and colour tables no clip uses are dropped, and a table in use stays',()=>{
  const project=newProject(),asset=video('graded'),grade=(lutId:string)=>({enabled:true,intensity:1,lutId});
  const inner={...newClip('video-1',asset),id:'inner',duration:2,colorGrade:grade('nested')};
  const old={...project,media:[asset],markers:[{id:'marker',time:1,label:'마커 1',color:'#e6bc61'}],
    tracks:project.tracks.map(track=>track.id==='audio-1'?{...track,solo:true}:track),
    colorLuts:[identityLut('used'),identityLut('nested'),identityLut('unused')],
    clips:[{...newClip('video-1',asset),id:'graded',duration:2,colorGrade:grade('used')},
      {...newClip('video-1',asset),id:'group',start:2,duration:2,compound:{derivedMediaId:asset.id,start:0,tracks:[{...project.tracks[0],solo:true}],clips:[inner]}}]};
  const before=JSON.stringify(old),cleaned=dropRemovedFeatures(old) as unknown as ReturnType<typeof newProject>;
  assert.equal(JSON.stringify(old),before,'the parsed file is not modified in place');
  assertProject(cleaned);
  assert.ok(!('markers' in cleaned));assert.ok(!JSON.stringify(cleaned).includes('"solo"'));
  assert.deepEqual(cleaned.tracks.map(track=>track.id),project.tracks.map(track=>track.id));
  assert.deepEqual(cleaned.colorLuts!.map(lut=>lut.id),['used','nested']);
  assert.deepEqual(cleaned.clips.map(clip=>clip.colorGrade?.lutId),['used',undefined]);
  // With no clip left to use one the list itself goes; a list with nothing to drop is not copied.
  assert.ok(!('colorLuts' in dropRemovedFeatures({...old,clips:[]})));
  const tidy={...old,colorLuts:old.colorLuts.slice(0,2)};assert.equal(dropRemovedFeatures(tidy).colorLuts,tidy.colorLuts);
});
