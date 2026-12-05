import test from 'node:test';
import assert from 'node:assert/strict';
import {newClip,newProject} from '../shared/project';
import {assertProject} from '../shared/validation';
import {applyCombination,combinationProject,planCombination,uncombineClip} from '../shared/combine';
import {restoreColorLuts} from '../shared/color-edits';
import {parseCube} from '../shared/color';
import {walkClips,mapClipTree} from '../shared/clip-tree';
import type {Clip,MediaAsset,Project} from '../shared/types';

const media:MediaAsset={id:'source',path:'C:/source.mp4',name:'source',kind:'video',duration:20,width:200,height:100,fps:30,hasAudio:false,sourceRevision:'a'.repeat(64)};
const derived=(id:string,duration:number):MediaAsset=>({...media,id,path:`C:/${id}.mov`,duration,hasAlpha:true});
const lut={...parseCube('LUT_3D_SIZE 2\n'+Array.from({length:8},(_,i)=>[i%2,Math.floor(i/2)%2,Math.floor(i/4)%2].join(' ')).join('\n')),id:'lut'};
function scene():Project{
  const p=newProject();p.media=[media];p.colorLuts=[lut];
  p.clips=[{...newClip('video-1',media,4),id:'source-clip',duration:4,in:2,colorGrade:{enabled:true,intensity:1,lutId:lut.id}},{...newClip('text-1',undefined,5),id:'caption',duration:2}];
  return p;
}
function combine(p:Project,ids:string[],id:string){const plan=planCombination(p,ids);return applyCombination(p,plan,p.clips.filter(c=>ids.includes(c.id)),derived(id,plan.end-plan.start));}

test('nested compounds retain their LUT dependency through paste and uncombine',()=>{
  const p=scene(),first=combine(p,['source-clip','caption'],'combined');assertProject(first.project);
  assertProject(combinationProject(first.project,[first.clip.id]));
  const second=combine(first.project,[first.clip.id],'nested'),nested=second.project;assertProject(nested);
  assert.equal([...walkClips(nested.clips)].length,4);
  const deleted={...nested,clips:[],colorLuts:undefined},restored=restoreColorLuts(deleted,nested.clips,nested.colorLuts!);
  const pasted={...restored,clips:structuredClone(nested.clips)};assertProject(pasted);
  const unpacked=uncombineClip(uncombineClip(pasted,second.clip.id).project,first.clip.id);assertProject(unpacked.project);
  assert.equal(unpacked.project.clips.find(c=>c.id==='source-clip')!.colorGrade!.lutId,lut.id);
  assert.throws(()=>restoreColorLuts(deleted,nested.clips,[]));
});

test('clip-tree traversal is bounded and leaves unchanged history snapshots intact',()=>{
  const clips=scene().clips;assert.equal(mapClipTree(clips,c=>c),clips);
  const recursive:Clip={...clips[0]};recursive.compound={derivedMediaId:media.id,start:0,tracks:newProject().tracks,clips:[recursive]};
  assert.throws(()=>[...walkClips([recursive])],/깊게/);assert.throws(()=>mapClipTree([recursive],c=>c),/깊게/);
});

test('combining permits eight nested levels and rejects a ninth before rendering',()=>{
  let project=scene();
  for(let depth=1;depth<=8;depth++){
    const combined=combine(project,project.clips.map(clip=>clip.id),`level-${depth}`);
    project=combined.project;assertProject(project);
  }
  const before=JSON.stringify(project),deep=project.clips[0].id;
  assert.throws(()=>planCombination(project,[deep]),/깊게/);
  assert.throws(()=>combinationProject(project,[deep]),/깊게/);
  assert.equal(JSON.stringify(project),before);
  const unrelated={...newClip('text-1',undefined,10),id:'plain',duration:2};
  assert.deepEqual(planCombination({...project,clips:[...project.clips,unrelated]},['plain']).ids,['plain']);
});
