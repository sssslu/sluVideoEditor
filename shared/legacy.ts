/** Features that are no longer part of the editor are taken out of a parsed project file before
 * validation, so nothing here assumes the file's shape.
 * Object tracking, stabilization, background removal and AI enhancement: a clip processed by one
 * of them already plays its processed file, so its picture stays; what goes is the link back to
 * its original, and motion that followed a tracked object.
 * Timeline markers and track solo: dropped, so every track plays as its hide and mute buttons say.
 * Colour tables no clip uses: dropped, as there is no longer a panel to remove them in. */
export function dropRemovedFeatures<T>(value:T):T {
  if(!record(value))return value;
  const project:Record<string,unknown>={...value};
  delete project.motionPaths;delete project.markers;
  if(Array.isArray(project.fileReferences)){
    const kept=project.fileReferences.filter(reference=>!record(reference)||reference.kind!=='tracking');
    if(kept.length)project.fileReferences=kept;else delete project.fileReferences;
  }
  if(Array.isArray(project.tracks))project.tracks=tracks(project.tracks);
  project.clips=clips(project.clips,0);
  if(Array.isArray(project.colorLuts)){
    const used=usedLuts(project.clips,0,new Set()),kept=project.colorLuts.filter(lut=>!record(lut)||used.has(lut.id));
    if(kept.length<project.colorLuts.length){if(kept.length)project.colorLuts=kept;else delete project.colorLuts;}
  }
  return project as T;
}
const record=(value:unknown):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value);
const tracks=(list:unknown[]):unknown[]=>list.map(item=>{
  if(!record(item)||!('solo' in item))return item;
  const track:Record<string,unknown>={...item};delete track.solo;return track;
});
function clips(list:unknown,depth:number):unknown {
  if(!Array.isArray(list)||depth>8)return list;
  return list.map(item=>{
    if(!record(item))return item;
    const clip:Record<string,unknown>={...item};
    for(const key of ['motionBinding','stabilization','cutout','enhancement'])delete clip[key];
    if(record(clip.reversal)){
      const reversal:Record<string,unknown>={...clip.reversal};delete reversal.priorStabilization;
      // A reversal that later processing was stacked on can no longer be undone either.
      if(reversal.derivedMediaId===clip.mediaId)clip.reversal=reversal;else delete clip.reversal;
    }
    if(record(clip.compound)){
      const compound:Record<string,unknown>={...clip.compound,clips:clips(clip.compound.clips,depth+1)};
      if(Array.isArray(compound.tracks))compound.tracks=tracks(compound.tracks);
      clip.compound=compound;
    }
    return clip;
  });
}
/** The colour tables that clips, and the clips inside combined clips, refer to. */
function usedLuts(list:unknown,depth:number,found:Set<unknown>):Set<unknown> {
  if(!Array.isArray(list)||depth>8)return found;
  for(const item of list){
    if(!record(item))continue;
    if(record(item.colorGrade)&&item.colorGrade.lutId!==undefined)found.add(item.colorGrade.lutId);
    if(record(item.compound))usedLuts(item.compound.clips,depth+1,found);
  }
  return found;
}
