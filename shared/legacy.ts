/** Object tracking, stabilization, background removal and AI enhancement are no longer part of
 * the editor. A clip that was processed by one of them already plays its processed file, so its
 * picture stays; what goes is the link back to its original, and motion that followed a tracked
 * object. Runs on a parsed project file before validation, so it assumes nothing about its shape. */
export function dropRemovedFeatures<T>(value:T):T {
  if(!record(value))return value;
  const project:Record<string,unknown>={...value};
  delete project.motionPaths;
  if(Array.isArray(project.fileReferences)){
    const kept=project.fileReferences.filter(reference=>!record(reference)||reference.kind!=='tracking');
    if(kept.length)project.fileReferences=kept;else delete project.fileReferences;
  }
  project.clips=clips(project.clips,0);
  return project as T;
}
const record=(value:unknown):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value);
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
    if(record(clip.compound))clip.compound={...clip.compound,clips:clips(clip.compound.clips,depth+1)};
    return clip;
  });
}
