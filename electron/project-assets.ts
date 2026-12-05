import path from 'node:path';
import {promises as fs} from 'node:fs';
import type {Project} from '../shared/types';
import type {ProjectFileReference} from '../shared/project-files';
import {assertProject} from '../shared/validation';
import {atomicWrite,serializeProject} from './project-store';
import {fileDigests,checkAbort,copyAsset,assetDirectory,relativeAsset,type FileDigest} from './file-digest';
import {requireSourceRevision,readSourceRevision} from './source-revision';
import {assertOutputNotSource,pathKey,localFilePath} from './file-policy';

type Progress=(progress:number,message:string)=>void;
function assertLocalPaths(project:Project){assertProject(project);if(project.media.some(m=>!localFilePath(m.path)))throw new Error('프로젝트에는 로컬 파일의 절대 경로가 필요합니다.');}
const reference=(id:string,digest:FileDigest,relativePath?:string):ProjectFileReference=>({kind:'media',id,sha256:digest.sha256,bytes:digest.bytes,revision:digest.revision,...(relativePath?{relativePath}:{})});

/** Publish JSON last: interruption never replaces the last usable project with
 * an incomplete collection. Completed immutable assets may be reused next time.
 * Ordinary saves keep the references a collection made; explicit collection copies all media. */
export async function saveProjectWithAssets(project:Project,file:string,options:{collect?:boolean;signal?:AbortSignal;progress?:Progress}={}){
  assertLocalPaths(project);serializeProject(project);checkAbort(options.signal);if(!localFilePath(file))throw new Error('로컬 프로젝트 저장 경로를 선택하세요.');
  await assertOutputNotSource(file,project.media.map(m=>m.path));
  await fs.mkdir(path.dirname(file),{recursive:true});const projectRoot=await fs.realpath(path.dirname(file));
  const result=structuredClone(project);result.version=10;result.updatedAt=new Date().toISOString();
  const refs:ProjectFileReference[]=[],sources=new Map<string,FileDigest>(),original=new Map(project.media.map(m=>[m.id,m]));
  const progress=(index:number,fraction:number,message:string)=>options.progress?.((index+fraction)/Math.max(1,project.media.length),message);
  let directory:string|undefined;const getDirectory=async()=>directory??=await assetDirectory(file);
  const relative=(asset:string)=>path.relative(projectRoot,asset).split(path.sep).join('/');
  for(let index=0;index<result.media.length;index++){
    checkAbort(options.signal);const media=result.media[index],old=project.fileReferences?.find(r=>r.id===media.id);
    if(!options.collect&&!old)continue;
    let digest:FileDigest;
    try{digest=await fileDigests.read(media.path,options.signal,(bytes,total)=>progress(index,.4*bytes/Math.max(1,total),`${media.name} 확인 중`));}
    catch(error){if(!options.collect&&(error as NodeJS.ErrnoException).code==='ENOENT'){if(old)refs.push({...old,relativePath:undefined});continue;}throw error;}
    // Metadata must describe the bytes being collected. Changed files need the
    // established probe/refresh path instead of inheriting obsolete timing.
    if(options.collect&&media.sourceRevision&&digest.revision!==media.sourceRevision)throw new Error(`원본이 변경되었습니다. 프로젝트를 다시 연 뒤 모아 저장하세요: ${media.name}`);
    sources.set(media.id,digest);
    if(options.collect){
      const copied=await copyAsset(media.path,await getDirectory(),digest,options.signal,(bytes,total)=>progress(index,.4+.5*bytes/Math.max(1,total),`${media.name} 복사 중`));
      media.path=copied.path;media.sourceRevision=copied.revision;delete media.proxyPath;delete media.thumbnail;
      refs.push(reference(media.id,copied,relative(copied.path)));
    }else{
      // A save-as outside the collected folder must not retain a relative path
      // which would unexpectedly select a different nearby file on next open.
      let local:string|undefined;
      if(old?.relativePath){const candidate=await relativeAsset(file,old.relativePath);if(candidate&&pathKey(candidate)===pathKey(media.path))local=old.relativePath;}
      refs.push(reference(media.id,digest,local));
    }
    progress(index,1,`${media.name} 확인 완료`);
  }
  // Recheck originals after the entire copy, not only after each individual
  // asset, so concurrent replacement cannot publish a mixed collection.
  for(const [id,digest] of sources)await requireSourceRevision(original.get(id)!.path,digest.revision);
  result.fileReferences=refs.length?refs:undefined;checkAbort(options.signal);
  await atomicWrite(file,serializeProject(result,true));options.progress?.(1,'프로젝트 저장 완료');return result;
}

/** Apply a verified source relocation. A matching filename, size or timestamp
 * alone never authorizes treating another file as the recorded source. */
export async function relocateProjectSources(project:Project,replacements:ReadonlyMap<string,string>,signal?:AbortSignal):Promise<Project>{
  assertLocalPaths(project);for(const replacement of replacements.values())if(!localFilePath(replacement))throw new Error('로컬 원본 파일을 선택하세요.');
  const result=structuredClone(project),verified=new Map<string,FileDigest>();
  for(const media of result.media){
    const replacement=replacements.get(media.id);if(!replacement)continue;
    const ref=result.fileReferences?.find(r=>r.id===media.id),old=media.sourceRevision;
    const changedPath=pathKey(media.path)!==pathKey(replacement);media.path=replacement;
    if(changedPath){delete media.proxyPath;delete media.thumbnail;}
    if(!ref||ref.revision!==old)continue;
    try{
      const revision=await readSourceRevision(replacement);if(!changedPath&&revision===old)continue;
      const digest=await fileDigests.read(replacement,signal);if(digest.sha256!==ref.sha256||digest.bytes!==ref.bytes)continue;
      verified.set(media.id,digest);media.sourceRevision=digest.revision;delete media.proxyPath;delete media.thumbnail;
      Object.assign(ref,{revision:digest.revision});
    }catch(error){checkAbort(signal);if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  }
  for(const [id,digest] of verified)await requireSourceRevision(result.media.find(m=>m.id===id)!.path,digest.revision);
  assertProject(result);return result;
}

/** Prefer project-local assets even when the original absolute paths still
 * exist. The user may have intentionally copied a project to another drive. */
export async function resolveProjectAssets(project:Project,file:string,signal?:AbortSignal){
  assertLocalPaths(project);const result=structuredClone(project),replacements=new Map<string,string>();
  for(const ref of result.fileReferences||[]){
    if(!ref.relativePath)continue;const candidate=await relativeAsset(file,ref.relativePath);if(candidate)replacements.set(ref.id,candidate);
  }
  for(const media of result.media)if(!replacements.has(media.id))replacements.set(media.id,media.path);
  return relocateProjectSources(result,replacements,signal);
}
