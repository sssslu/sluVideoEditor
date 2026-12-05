import test from 'node:test';
import assert from 'node:assert/strict';
import {newProject,newClip} from '../shared/project';
import type {MediaAsset,Track} from '../shared/types';
import {assertProject} from '../shared/validation';
import {parseCube} from '../shared/color';
import {captureClipClipboard,pasteClipClipboard} from '../src/clip-clipboard';
import {pruneEmptiedTracks} from '../src/timeline-model';

const media:MediaAsset={id:'source',path:'C:\\source.mp4',name:'source',kind:'video',duration:12,width:200,height:100,fps:30,hasAudio:true,videoStart:0,videoEnd:12,sourceRevision:'a'.repeat(64)};
const track=(id:string,type:Track['type']='video'):Track=>({id,type,name:id,muted:false,hidden:false,locked:false});
function scene(){const project=newProject();project.media=[media];return project;}

test('cutting the sole audio, text or secondary video clip restores its pruned track and order on paste',()=>{
  for(const type of ['audio','text','video'] as const){
    const project=scene(),target=track('cut-track',type);target.height=91;target.muted=true;
    project.tracks.splice(1,0,target);
    const clip={...newClip(target.id,type==='text'?undefined:media),id:'cut',start:2,duration:3};project.clips=[clip];
    const clipboard=captureClipClipboard(project,[clip.id],true)!,cut=pruneEmptiedTracks(project,{...project,clips:[]});
    assert.ok(!cut.tracks.some(value=>value.id===target.id));
    const pasted=pasteClipClipboard(cut,clipboard,7)!;
    assert.deepEqual(pasted.project.tracks,project.tracks);assertProject(pasted.project);
    assert.equal(pasted.project.clips[0].start,7);assert.equal(pasted.project.clips[0].trackId,target.id);
    assert.notEqual(pasted.selected[0],clip.id);assert.equal(cut.clips.length,0);
  }
});

test('paste preserves current locks, cut excludes locked clips, and foreign missing tracks stay excluded',()=>{
  const project=scene();project.tracks.find(value=>value.id==='audio-1')!.locked=true;
  project.clips=[{...newClip('video-1',media),id:'video'},{...newClip('audio-1',media),id:'audio'},{...newClip('text-1'),id:'text'}];
  const cut=captureClipClipboard(project,['video','audio','text'],true)!;assert.deepEqual(cut.clips.map(clip=>clip.id),['video','text']);
  const clipboard=captureClipClipboard(project,['video','audio','text'])!;
  const locked={...project,tracks:project.tracks.map(value=>value.id==='video-1'?{...value,locked:true}:value)};
  assert.deepEqual(pasteClipClipboard(locked,clipboard,20)!.project.clips.slice(3).map(clip=>clip.trackId),['text-1']);
  const foreign={...scene(),tracks:[track('video-1')]};
  assert.deepEqual(pasteClipClipboard(foreign,clipboard,0)!.project.clips.map(clip=>clip.trackId),['video-1']);
});

test('restoring several tracks uses original neighbors while leaving new and reordered surviving tracks alone',()=>{
  const project=scene();project.tracks=[track('base'),track('middle'),track('upper'),track('caption','text'),track('audio','audio')];
  project.clips=[{...newClip('middle',media),id:'middle-clip'},{...newClip('upper',media),id:'upper-clip'},{...newClip('audio',media),id:'audio-clip'}];
  const clipboard=captureClipClipboard(project,project.clips.map(clip=>clip.id),true)!;
  const cut={...project,clips:[],tracks:[project.tracks[0],track('new'),project.tracks[3]]};
  const pasted=pasteClipClipboard(cut,clipboard,0)!;
  assert.deepEqual(pasted.project.tracks.map(value=>value.id),['base','new','middle','upper','caption','audio']);
  assert.deepEqual(cut.tracks.map(value=>value.id),['base','new','caption']);assertProject(pasted.project);
});

test('track, clip and timeline limits fail atomically, including overlap-created tracks',()=>{
  const project=scene();project.clips=[{...newClip('text-1'),id:'caption',duration:3}];
  const clipboard=captureClipClipboard(project,['caption'])!;
  const full={...project,clips:[],tracks:Array.from({length:100},(_,i)=>track(`full-${i}`))},before=structuredClone(full);
  assert.throws(()=>pasteClipClipboard(full,clipboard,0),/100개/);assert.deepEqual(full,before);
  const occupied={...project,tracks:[project.tracks.find(value=>value.id==='text-1')!,...Array.from({length:99},(_,i)=>track(`other-${i}`))]};
  assert.throws(()=>pasteClipClipboard(occupied,clipboard,0),/100개/);assert.equal(occupied.clips.length,1);
  const many={...project,clips:Array.from({length:10000},(_,i)=>({...project.clips[0],id:`clip-${i}`}))};
  assert.throws(()=>pasteClipClipboard(many,clipboard,0),/클립 수/);assert.throws(()=>pasteClipClipboard(project,clipboard,86399),/타임라인/);
});

test('copy and paste retain compound-internal LUTs and untouched internal IDs',()=>{
  const inner=scene(),lut={...parseCube('LUT_3D_SIZE 2\n'+Array.from({length:8},(_,i)=>`${i%2} ${Math.floor(i/2)%2} ${Math.floor(i/4)%2}`).join('\n')),id:'inner-lut'};
  inner.clips=[{...newClip('video-1',media),id:'source-clip'},{...newClip('text-1'),id:'caption',duration:12}];
  inner.clips[0].colorGrade={enabled:true,intensity:1,lutId:lut.id};inner.colorLuts=[lut];
  const derived={...media,id:'derived',path:'C:\\derived.mp4'};
  const project={...inner,media:[media,derived],clips:[{...newClip('video-1',derived),id:'compound',compound:{derivedMediaId:derived.id,start:0,clips:inner.clips,tracks:inner.tracks}}]};assertProject(project);
  const clipboard=captureClipClipboard(project,['compound'])!;
  assert.equal(clipboard.colorLuts.length,1);
  const pasted=pasteClipClipboard({...project,clips:[],colorLuts:undefined},clipboard,20)!;
  assertProject(pasted.project);assert.deepEqual(pasted.project.clips[0].compound,project.clips[0].compound);
  assert.equal(pasted.project.colorLuts?.[0].id,lut.id);
});

test('transition copies keep selected pairs and convert their duration when project fps changes',()=>{
  const project=scene();project.clips=[{...newClip('video-1',media),id:'a',in:1,duration:2},{...newClip('video-1',media),id:'b',start:2,in:3,duration:2}];
  project.transitions=[{id:'cut',fromClipId:'a',toClipId:'b',kind:'dissolve',durationFrames:12,easing:'linear',direction:'left',audio:'linear'}];
  const clipboard=captureClipClipboard(project,['a','b'])!,pasted=pasteClipClipboard({...project,fps:60,clips:[],transitions:[]},clipboard,5)!;
  assert.equal(pasted.project.transitions?.[0].durationFrames,24);assert.deepEqual(pasted.project.transitions?.map(value=>[value.fromClipId,value.toClipId]),[pasted.selected]);assertProject(pasted.project);
  assert.equal(captureClipClipboard(project,['a'])!.transitions.length,0);
});
