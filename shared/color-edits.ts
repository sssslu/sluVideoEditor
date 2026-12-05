import type {Clip,ColorLut,Project} from './types';
import {assertColorLut,MAX_PROJECT_LUT_VALUES} from './color';
import {walkClips} from './clip-tree';
export function addColorLut(project:Project,lut:ColorLut):Project {
  assertColorLut(lut);const previous=project.colorLuts?.find(l=>l.id===lut.id);
  if(previous){if(JSON.stringify(previous)!==JSON.stringify(lut))throw new Error('같은 ID의 다른 LUT가 있습니다.');return project;}
  const luts=[...(project.colorLuts||[]),lut];if(luts.length>32||luts.reduce((n,l)=>n+3*l.size**3,0)>MAX_PROJECT_LUT_VALUES)throw new Error('프로젝트의 LUT 용량을 초과했습니다. 사용하지 않는 LUT를 정리하세요.');
  return {...project,version:10,colorLuts:luts};
}
/** Clipboard snapshots retain embedded LUTs even after unused-library cleanup or undo. */
export function restoreColorLuts(project:Project,clips:Clip[],available:ColorLut[]):Project {
  let next=project;const required=new Set([...walkClips(clips)].flatMap(c=>c.colorGrade?.lutId?[c.colorGrade.lutId]:[]));
  for(const id of required){const lut=available.find(l=>l.id===id);if(lut)next=addColorLut(next,lut);else if(!next.colorLuts?.some(l=>l.id===id))throw new Error('복사한 클립의 LUT 데이터가 없습니다.');}
  return next;
}
