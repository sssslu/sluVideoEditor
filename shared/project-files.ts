import type {Project} from './types';

/** The revision binds a content hash to the precise file which was verified. */
export interface ProjectFileReference {kind:'media';id:string;sha256:string;bytes:number;revision:string;relativePath?:string}
const validIdentity=(r:{sha256:string;bytes:number;revision:string})=>!!r&&typeof r==='object'&&typeof r.sha256==='string'&&/^[a-f0-9]{64}$/.test(r.sha256)&&typeof r.revision==='string'&&/^[a-f0-9]{64}$/.test(r.revision)&&Number.isSafeInteger(r.bytes)&&r.bytes>=0;
export function validRelativeAssetPath(value:unknown):value is string {
  return typeof value==='string'&&value.length>0&&value.length<=8192&&!/[\\:\x00-\x1f<>"|?*]/.test(value)&&value.split('/').every(part=>!!part&&part!=='.'&&part!=='..'&&!/[. ]$/.test(part)&&!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}
export function assertProjectFiles(project:Project){
  const refs=project.fileReferences;if(refs===undefined)return;
  if(project.version<8||!Array.isArray(refs)||refs.length>3000)throw new Error('프로젝트 파일 연결 정보가 올바르지 않습니다.');
  const media=new Set(project.media.map(m=>m.id)),seen=new Set<string>();
  for(const r of refs){
    if(!r||typeof r!=='object'||r.kind!=='media'||typeof r.id!=='string'||!media.has(r.id)||!validIdentity(r)||(r.relativePath!==undefined&&!validRelativeAssetPath(r.relativePath))||seen.has(r.id))throw new Error('프로젝트 파일 연결 정보가 올바르지 않습니다.');
    seen.add(r.id);
  }
}
export function pruneProjectFiles(project:Project):Project {
  if(!project.fileReferences)return project;
  const media=new Set(project.media.map(m=>m.id));
  const refs=project.fileReferences.filter(r=>media.has(r.id));
  return refs.length===project.fileReferences.length?project:{...project,fileReferences:refs.length?refs:undefined};
}
