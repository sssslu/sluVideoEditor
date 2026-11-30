import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {AudioProfileBuilder,decodeAudioProfile,encodeAudioProfile,PROFILE_RATE,type AudioProfile} from '../shared/audio-profile';
import {readSourceRevision} from './source-revision';
import {runProcess,type EngineContext} from './media';

/** One profile at a time: each is a full decode of a file's audio, and several at once would only
 * fight the editor for the disk. Requests for the same file share one run. */
const running=new Map<string,Promise<AudioProfile>>();
let queue:Promise<unknown>=Promise.resolve();

async function build(file:string,ctx:EngineContext,signal?:AbortSignal):Promise<AudioProfile> {
  const builder=new AudioProfileBuilder(2);let pending:Buffer=Buffer.alloc(0);
  // The same resample and stereo layout as the export mixer, so a mono file weighs what it will weigh in the mix.
  await runProcess(ctx.ffmpeg,['-hide_banner','-loglevel','error','-nostdin','-protocol_whitelist','file,pipe','-i',file,'-map','0:a:0','-vn','-af',`aresample=${PROFILE_RATE},aformat=sample_fmts=flt:channel_layouts=stereo`,'-f','f32le','pipe:1'],{signal,captureStdout:false,onStdout:data=>{
    const all=pending.length?Buffer.concat([pending,data]):data,size=all.length-all.length%8;
    // Copy to an aligned buffer: a pipe chunk may start at any byte offset.
    if(size){const samples=new Float32Array(size/4);Buffer.from(samples.buffer).set(all.subarray(0,size));builder.push(samples);}
    pending=all.subarray(size);
  }});
  return builder.finish();
}

/** The cached profile of a file's first audio stream, made on first use. Keyed by the file's identity
 * (path, size, times), so an edited or replaced recording gets a new one. */
export async function audioProfile(file:string,ctx:EngineContext,signal?:AbortSignal):Promise<AudioProfile> {
  const key=createHash('sha256').update(await readSourceRevision(file)).digest('hex').slice(0,28),target=path.join(ctx.cacheDir,`${key}-audio-profile.bin`);
  const cached=await fs.readFile(target).then(bytes=>decodeAudioProfile(bytes),()=>undefined);if(cached)return cached;
  const existing=running.get(target);if(existing)return existing;
  const job=queue.then(()=>build(file,ctx,signal)).then(async profile=>{
    await fs.mkdir(ctx.cacheDir,{recursive:true});const temporary=`${target}.${randomUUID()}.partial`;
    try{await fs.writeFile(temporary,encodeAudioProfile(profile));await fs.rename(temporary,target);}catch{await fs.rm(temporary,{force:true}).catch(()=>{});}
    return profile;
  });
  running.set(target,job);queue=job.catch(()=>{});void job.finally(()=>{if(running.get(target)===job)running.delete(target);}).catch(()=>{});
  return job;
}
