import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {newClip,newProject} from '../shared/project';
import {assertProject} from '../shared/validation';
import {dropRemovedFeatures} from '../shared/legacy';
import {applyCutout,applyEnhancement,applyReversal,applyStabilization,restoreCutout,restoreEnhancement,restoreReversal,restoreStabilization} from '../shared/processing';
import {attachMotion} from '../shared/motion';
import type {MotionAnalysis,MotionSample} from '../shared/tracking';
import {readProject} from '../electron/project-store';
import type {MediaAsset,Project} from '../shared/types';
import {identityLut} from './lut';

const revision='a'.repeat(64);
const video=(id:string,extra:Partial<MediaAsset>={}):MediaAsset=>({id,name:`${id}.mp4`,path:`C:/${id}.mp4`,kind:'video',duration:20,width:1920,height:1080,fps:30,hasAudio:true,...extra});

/** A project as 1.18 saved it: tracking, stabilization, background removal, enhancement and reverse,
 * which are all still features, next to the markers and track solo that are not. */
function oldProject(){
  const project=newProject(),original=video('original',{sourceRevision:revision}),steady=video('steady'),person=video('person',{hasAlpha:true}),sharp=video('sharp'),reversed=video('reversed');
  const clip=(id:string,start:number,extra:object={})=>({...newClip('video-1',original),id,start,duration:2,...extra});
  const sample:MotionSample={time:0,box:{x:.2,y:.3,width:.2,height:.2},score:.8,status:'tracked',anchor:false};
  const analysis:MotionAnalysis={version:1,id:'analysis',mediaId:original.id,path:'C:/motion.slutrack',sourceRevision:revision,sourceWidth:1920,sourceHeight:1080,analysisWidth:1280,analysisHeight:720,start:0,end:12,firstFrameTime:0,frames:360,anchors:[{time:0,box:sample.box}],backend:'cpu'};
  const stable=applyStabilization(clip('stable',0,{in:3}),steady,original,3,{smoothing:30});
  const processed:Project={...project,media:[original,steady,person,sharp,reversed],clips:[
    stable,
    applyCutout(clip('cut',2),person,{quality:'portrait'}),
    applyEnhancement(clip('sharp',4),sharp,2),
    applyReversal({...stable,id:'backwards',start:6},reversed),
    clip('tracked',8),
    {...newClip('text-1'),id:'follower',start:8,duration:2},
  ]};
  const tracked=attachMotion(processed,'tracked',['follower'],analysis,sample,8,true);
  return {...tracked,markers:[{id:'marker',time:1,label:'마커 1',color:'#e6bc61'}],
    tracks:tracked.tracks.map(track=>track.id==='audio-1'?{...track,solo:true}:track),
    fileReferences:[{kind:'media' as const,id:original.id,sha256:revision,bytes:10,revision},{kind:'tracking' as const,id:analysis.id,sha256:revision,bytes:20,revision,source:{sha256:revision,bytes:10,revision}}]};
}

test('tracking, stabilization, background removal and enhancement survive opening an old project',()=>{
  const old=oldProject(),before=JSON.stringify(old),opened=dropRemovedFeatures(old) as unknown as Project;
  assert.equal(JSON.stringify(old),before,'the parsed file is not modified in place');
  assertProject(opened);
  // Only the markers and the solo flag go: every clip, its processing records and the tracking data stay as saved.
  assert.deepEqual(opened.clips,old.clips);assert.deepEqual(opened.motionPaths,old.motionPaths);assert.deepEqual(opened.fileReferences,old.fileReferences);assert.deepEqual(opened.media,old.media);
  const clip=(id:string)=>opened.clips.find(c=>c.id===id)!;
  assert.equal(clip('follower').motionBinding!.analysisId,'analysis');assert.equal(clip('follower').motionBinding!.followScale,true);
  // Each processed clip can still go back to the file and the moment it was made from.
  assert.deepEqual([restoreStabilization(clip('stable')).mediaId,restoreStabilization(clip('stable')).in],['original',3]);
  assert.equal(restoreCutout(clip('cut')).mediaId,'original');assert.equal(restoreEnhancement(clip('sharp')).mediaId,'original');
  const forward=restoreReversal(clip('backwards'));assert.equal(forward.mediaId,'steady');assert.deepEqual(forward.stabilization,clip('stable').stabilization);
});

test('a file with nothing to clean is unchanged, and odd input is left alone',()=>{
  const plain=newProject();assert.deepEqual(dropRemovedFeatures(plain),plain);
  const references={...plain,fileReferences:[{kind:'tracking',id:'a'}]} as unknown as typeof plain;assert.deepEqual(dropRemovedFeatures(references).fileReferences,references.fileReferences);
  for(const odd of [null,7,'text',[1,2],{clips:'none'},{clips:[null,3,{reversal:5,compound:{clips:9}}]}])assert.doesNotThrow(()=>dropRemovedFeatures(odd));
  assert.deepEqual(dropRemovedFeatures({clips:[null,3]}),{clips:[null,3]});
  assert.deepEqual(dropRemovedFeatures({tracks:[null,7,{id:'a',solo:1}],colorLuts:[3,null,{id:'x'}],clips:[]}),{tracks:[null,7,{id:'a'}],colorLuts:[3,null],clips:[]});
});

test('opening an old project file cleans it in memory and leaves the file as it was',async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'slu-legacy-')),file=path.join(directory,'old.sluproj'),old=oldProject(),content=JSON.stringify(old);
  await writeFile(file,content);
  const opened=await readProject(file);assertProject(opened);
  assert.ok(!('markers' in opened));assert.ok(!JSON.stringify(opened.tracks).includes('"solo"'));
  assert.deepEqual(opened.motionPaths,old.motionPaths);assert.equal(opened.clips.length,6);
  assert.deepEqual(opened.clips.map(c=>[!!c.stabilization,!!c.cutout,!!c.enhancement,!!c.reversal,!!c.motionBinding]),old.clips.map(c=>[!!c.stabilization,!!c.cutout,!!c.enhancement,!!c.reversal,!!c.motionBinding]));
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

test('the processing records of clips inside a combined clip stay, and its tracks lose solo',()=>{
  const project=newProject(),original=video('original'),steady=video('steady'),flat=video('flat');
  const inner=applyStabilization({...newClip('video-1',original),id:'inner',in:1,duration:2},steady,original,1,{smoothing:12});
  const old={...project,media:[original,steady,flat],clips:[{...newClip('video-1',flat),id:'group',duration:2,compound:{derivedMediaId:flat.id,start:0,tracks:[{...project.tracks[0],solo:true}],clips:[inner]}}]};
  const cleaned=dropRemovedFeatures(old) as unknown as Project;assertProject(cleaned);
  const compound=cleaned.clips[0].compound!;
  assert.deepEqual(compound.clips,[inner]);assert.ok(!('solo' in compound.tracks[0]));
});
