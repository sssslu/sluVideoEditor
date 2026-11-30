import type {Clip,Project} from './types';
import {clipSourceTime} from './speed';
import {clipEnvelope} from './project';
import {audioTrackEnabled} from './effects';

/** A per-source summary of its sound, made once and cached beside the thumbnails:
 * - `peaks`: the largest sample of every 10 ms, as a level from -72 dBFS (0) to full scale (255).
 *   The timeline draws clip waveforms from it at any zoom; the 320 values stored in the project for a
 *   whole file were 1.5 s apart on an 8-minute recording.
 * - `power`: the loudness-weighted (ITU-R BS.1770 K-weighting) mean square of every 100 ms, summed
 *   over the channels. Any stretch of the timeline can be given a loudness from it by arithmetic, so
 *   the project's average loudness follows every edit without decoding audio again. */
export interface AudioProfile {peaks:Uint8Array;power:Float32Array}
export const PEAKS_PER_SECOND=100,BLOCKS_PER_SECOND=10,PROFILE_RATE=48000,PEAK_FLOOR_DB=-72;
export const peakLevel=(amplitude:number)=>Math.max(0,Math.min(255,Math.round((20*Math.log10(Math.max(amplitude,1e-9))-PEAK_FLOOR_DB)/-PEAK_FLOOR_DB*255)));
export const peakDb=(level:number)=>level/255*-PEAK_FLOOR_DB+PEAK_FLOOR_DB;

/** BS.1770 K-weighting for 48 kHz: a high shelf (the head) and a high-pass (RLB), as two biquads. */
const SHELF=[1.53512485958697,-2.69169618940638,1.19839281085285,-1.69065929318241,.73248077421585],HIGHPASS=[1,-2,1,-1.99004745483398,.99007225036621];
export class KWeighting {
  private s=[0,0,0,0];
  /** One sample in, one weighted sample out (direct form II transposed, both stages). */
  process(x:number):number {
    const s=this.s,a=SHELF[0]*x+s[0];s[0]=SHELF[1]*x-SHELF[3]*a+s[1];s[1]=SHELF[2]*x-SHELF[4]*a;
    const b=HIGHPASS[0]*a+s[2];s[2]=HIGHPASS[1]*a-HIGHPASS[3]*b+s[3];s[3]=HIGHPASS[2]*a-HIGHPASS[4]*b;
    return b;
  }
}

/** Collects interleaved float samples (any channel count, 48 kHz) into a profile. */
export class AudioProfileBuilder {
  private filters:KWeighting[];private peaks:number[]=[];private power:number[]=[];
  private peak=0;private peakCount=0;private sum=0;private blockCount=0;
  constructor(private channels:number){this.filters=Array.from({length:channels},()=>new KWeighting());}
  push(samples:Float32Array){
    const channels=this.channels,peakSize=PROFILE_RATE/PEAKS_PER_SECOND,blockSize=PROFILE_RATE/BLOCKS_PER_SECOND;
    for(let i=0;i+channels<=samples.length;i+=channels){
      for(let c=0;c<channels;c++){const x=samples[i+c],magnitude=x<0?-x:x;if(magnitude>this.peak)this.peak=magnitude;const y=this.filters[c].process(x);this.sum+=y*y;}
      if(++this.peakCount===peakSize){this.peaks.push(peakLevel(this.peak));this.peak=0;this.peakCount=0;}
      if(++this.blockCount===blockSize){this.power.push(this.sum/blockSize);this.sum=0;this.blockCount=0;}
    }
  }
  finish():AudioProfile {
    if(this.peakCount)this.peaks.push(peakLevel(this.peak));
    if(this.blockCount)this.power.push(this.sum/this.blockCount);
    return {peaks:Uint8Array.from(this.peaks),power:Float32Array.from(this.power)};
  }
}

const loudnessOf=(meanSquare:number)=>-0.691+10*Math.log10(meanSquare);
/** Integrated loudness (LUFS) of a run of 100 ms mean-square values: 400 ms blocks every 100 ms,
 * an absolute gate at -70 LUFS and a relative gate 10 LU under the level of what passed the first.
 * Undefined when nothing rises above the absolute gate (silence, or under 0.4 s). */
export function integratedLoudness(power:ArrayLike<number>):number|undefined {
  const blocks:number[]=[];
  for(let i=0;i+4<=power.length;i++){const mean=(power[i]+power[i+1]+power[i+2]+power[i+3])/4;if(mean>0&&loudnessOf(mean)>-70)blocks.push(mean);}
  if(!blocks.length)return undefined;
  const gate=blocks.reduce((sum,value)=>sum+value,0)/blocks.length/10;
  let sum=0,count=0;for(const value of blocks)if(value>gate){sum+=value;count++;}
  return count?loudnessOf(sum/count):undefined;
}

const fadeGain=(clip:Clip,local:number)=>{
  if(!clip.fadeIn&&!clip.fadeOut)return 1;
  const envelope=clipEnvelope(clip,local);let gain=1;
  if(clip.fadeIn>0)gain=Math.min(gain,Math.max(0,envelope.time/clip.fadeIn));
  if(clip.fadeOut>0)gain=Math.min(gain,Math.max(0,(envelope.duration-envelope.time)/clip.fadeOut));
  return gain;
};

/** The timeline's loudness-weighted power in 100 ms steps: every audible clip adds the power of the
 * source range it plays, scaled by its volume and fades. Clips that sound together add as power
 * (uncorrelated), and EQ and transition crossfades are not modelled: this is the meter for the status
 * line, not the measurement an export is checked with. `missing` counts audible clips whose source has
 * no profile yet. */
export function timelinePower(project:Project,profiles:ReadonlyMap<string,AudioProfile>):{power:Float32Array;missing:number;audible:number} {
  const tracks=new Map(project.tracks.map(track=>[track.id,track])),media=new Map(project.media.map(asset=>[asset.id,asset]));
  const sounding=project.clips.filter(clip=>clip.text===undefined&&clip.volume>0&&media.get(clip.mediaId||'')?.hasAudio&&audioTrackEnabled(project,tracks.get(clip.trackId)));
  const end=sounding.reduce((max,clip)=>Math.max(max,clip.start+clip.duration),0),power=new Float32Array(Math.ceil(end*BLOCKS_PER_SECOND-1e-9));let missing=0;
  for(const clip of sounding){
    const profile=profiles.get(clip.mediaId!);if(!profile){missing++;continue;}
    const first=Math.max(0,Math.floor(clip.start*BLOCKS_PER_SECOND+1e-9)),last=Math.min(power.length,Math.ceil((clip.start+clip.duration)*BLOCKS_PER_SECOND-1e-9));
    for(let block=first;block<last;block++){
      const local=Math.min(clip.duration,Math.max(0,(block+.5)/BLOCKS_PER_SECOND-clip.start)),index=Math.floor(clipSourceTime(clip,local)*BLOCKS_PER_SECOND);
      if(index<0||index>=profile.power.length)continue;
      const gain=clip.volume*fadeGain(clip,local);power[block]+=profile.power[index]*gain*gain;
    }
  }
  return {power,missing,audible:sounding.length};
}

export type ProjectLoudness={state:'none'}|{state:'pending'}|{state:'silent'}|{state:'ready';lufs:number};
/** Average loudness of the whole timeline for the status line. While profiles are still `loading`
 * the answer waits for them; a source that turned out to have no readable profile is left out. */
export function projectLoudness(project:Project,profiles:ReadonlyMap<string,AudioProfile>,loading=false):ProjectLoudness {
  const {power,missing,audible}=timelinePower(project,profiles);
  if(!audible)return {state:'none'};if(missing&&loading)return {state:'pending'};if(missing===audible)return {state:'none'};
  const lufs=integratedLoudness(power);return lufs===undefined?{state:'silent'}:{state:'ready',lufs};
}

/** Loudness of one clip as it plays (its volume and fades included), from its source's profile. */
export function clipLoudness(clip:Clip,profile:AudioProfile):number|undefined {
  const count=Math.ceil(clip.duration*BLOCKS_PER_SECOND-1e-9),power=new Float32Array(Math.max(0,count));
  for(let block=0;block<count;block++){const local=Math.min(clip.duration,(block+.5)/BLOCKS_PER_SECOND),index=Math.floor(clipSourceTime(clip,local)*BLOCKS_PER_SECOND);if(index>=0&&index<profile.power.length){const gain=clip.volume*fadeGain(clip,local);power[block]=profile.power[index]*gain*gain;}}
  return integratedLoudness(power);
}

/** Bar heights (0..1) for a clip's waveform between two local times, with the clip's volume applied,
 * on a 48 dB scale so that silence is flat, quiet speech is clearly lower than loud speech, and full
 * scale fills the bar. Per column, over the 10 ms peaks of the source range it covers:
 * - `peak`: the largest one (the outline; a single click still shows when zoomed far out);
 * - `body`: their root mean square (how loud that stretch is on the whole, so pauses and quiet
 *   passages stay visible when a column spans seconds). Zoomed in to one peak per column they agree. */
export const WAVEFORM_RANGE_DB=48;
const SQUARED=Float64Array.from({length:256},(_,level)=>level?10**(peakDb(level)/10):0);
export function waveformColumns(profile:AudioProfile,clip:Clip,from:number,to:number,columns:number):{peak:Float32Array;body:Float32Array} {
  const heights=new Float32Array(Math.max(0,columns)),body=new Float32Array(Math.max(0,columns)),gainDb=clip.volume>0?20*Math.log10(clip.volume):-Infinity,last=profile.peaks.length-1;
  if(!columns||last<0||!(to>from))return {peak:heights,body};
  for(let column=0;column<columns;column++){
    const a=clipSourceTime(clip,from+(to-from)*column/columns)*PEAKS_PER_SECOND,b=clipSourceTime(clip,from+(to-from)*(column+1)/columns)*PEAKS_PER_SECOND;
    let low=Math.floor(Math.min(a,b)),high=Math.ceil(Math.max(a,b))-1;if(high<0||low>last)continue;
    low=Math.max(0,low);high=Math.min(last,Math.max(low,high));
    let level=0,sum=0;for(let index=low;index<=high;index++){const value=profile.peaks[index];if(value>level)level=value;sum+=SQUARED[value];}
    if(!level)continue;
    heights[column]=Math.max(0,Math.min(1,(peakDb(level)+gainDb+WAVEFORM_RANGE_DB)/WAVEFORM_RANGE_DB));
    body[column]=Math.max(0,Math.min(1,(10*Math.log10(sum/(high-low+1))+gainDb+WAVEFORM_RANGE_DB)/WAVEFORM_RANGE_DB));
  }
  return {peak:heights,body};
}

/** File layout of a cached profile: "SLAP", version, counts, then the two arrays. */
const MAGIC=0x50414c53,VERSION=1;
export function encodeAudioProfile(profile:AudioProfile):Uint8Array {
  const bytes=new Uint8Array(16+profile.power.length*4+profile.peaks.length),view=new DataView(bytes.buffer);
  view.setUint32(0,MAGIC,true);view.setUint32(4,VERSION,true);view.setUint32(8,profile.power.length,true);view.setUint32(12,profile.peaks.length,true);
  for(let i=0;i<profile.power.length;i++)view.setFloat32(16+i*4,profile.power[i],true);
  bytes.set(profile.peaks,16+profile.power.length*4);return bytes;
}
export function decodeAudioProfile(bytes:Uint8Array):AudioProfile|undefined {
  if(bytes.length<16)return undefined;const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if(view.getUint32(0,true)!==MAGIC||view.getUint32(4,true)!==VERSION)return undefined;
  const blocks=view.getUint32(8,true),peaks=view.getUint32(12,true);if(bytes.length!==16+blocks*4+peaks)return undefined;
  const power=new Float32Array(blocks);for(let i=0;i<blocks;i++)power[i]=view.getFloat32(16+i*4,true);
  return {power,peaks:bytes.slice(16+blocks*4)};
}
