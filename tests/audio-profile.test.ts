import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {AudioProfileBuilder,integratedLoudness,projectLoudness,timelinePower,clipLoudness,waveformColumns,encodeAudioProfile,decodeAudioProfile,peakLevel,peakDb,PROFILE_RATE,type AudioProfile} from '../shared/audio-profile';
import {audioProfile} from '../electron/audio-profile';
import {probeMedia,renderProject,runProcess,type EngineContext} from '../electron/media';
import {newClip,newProject} from '../shared/project';
import type {Clip,ExportSettings,MediaAsset,Project} from '../shared/types';

const root=path.resolve('.test-artifacts/audio-profile');
const ctx:EngineContext={ffmpeg:path.resolve('resources/bin/ffmpeg.exe'),ffprobe:path.resolve('resources/bin/ffprobe.exe'),cacheDir:path.join(root,'cache')};
const ff=(args:string[])=>runProcess(ctx.ffmpeg,['-hide_banner','-loglevel','error','-nostdin','-y',...args],{maxOutputBytes:64*1024*1024});
/** ffmpeg's EBU R128 meter on a file's first audio stream. */
const reference=(file:string)=>new Promise<number>((resolve,reject)=>{let text='';const child=spawn(ctx.ffmpeg,['-hide_banner','-nostats','-nostdin','-i',file,'-map','0:a:0','-af','aresample=48000,aformat=channel_layouts=stereo,ebur128','-f','null','-']);child.stderr.on('data',data=>text+=data);child.on('error',reject);child.on('close',()=>resolve(Number(text.match(/Integrated loudness:\s*I:\s*(-?[\d.]+)/)?.[1])));});
/** Stereo sine at 48 kHz: `sections` of [seconds, amplitude]. */
function tone(sections:[number,number][],frequency=1000):AudioProfile {
  const builder=new AudioProfileBuilder(2);let n=0;
  for(const [seconds,amplitude] of sections){const samples=new Float32Array(Math.round(seconds*PROFILE_RATE)*2);for(let i=0;i<samples.length;i+=2,n++)samples[i]=samples[i+1]=amplitude*Math.sin(2*Math.PI*frequency*n/PROFILE_RATE);builder.push(samples);}
  return builder.finish();
}
const media=(id:string,duration:number):MediaAsset=>({id,path:path.join(root,`${id}.wav`),name:id,kind:'audio',duration,width:0,height:0,fps:0,hasAudio:true});
function project(assets:MediaAsset[],clips:Clip[]):Project {const p=newProject();p.media=assets;p.clips=clips;return p;}
const cut=(asset:MediaAsset,start:number,from:number,duration:number,change:Partial<Clip>={}):Clip=>({...newClip('audio-1',asset,start),in:from,duration,...change});

test('the profile measures loudness as BS.1770 does and keeps 10 ms peaks',()=>{
  // A 1 kHz sine at -20 dBFS in both channels reads -20 LUFS (the definition's calibration point).
  const steady=tone([[10,.1]]);
  assert.equal(steady.power.length,100);assert.equal(steady.peaks.length,1000);
  assert.ok(Math.abs(integratedLoudness(steady.power)!-(-20))<.05,String(integratedLoudness(steady.power)));
  assert.ok(Math.abs(peakDb(steady.peaks[500])-(-20))<.3,'peaks are stored within a third of a dB');
  // Low frequencies weigh less (the K-weighting high-pass): 50 Hz at the same level reads clearly lower.
  assert.ok(integratedLoudness(tone([[10,.1]],50).power)!<-24);
  // The relative gate drops a stretch 30 dB down, and silence does not pull the average down.
  const gated=tone([[10,.1],[10,.1/31.6],[10,0]]);
  assert.ok(Math.abs(integratedLoudness(gated.power)!-(-20))<.1,String(integratedLoudness(gated.power)));
  assert.equal(integratedLoudness(tone([[5,0]]).power),undefined,'silence has no loudness');
  assert.equal(integratedLoudness(tone([[.3,.1]]).power),undefined,'under 0.4 s there is no block to measure');
  assert.equal(peakLevel(1),255);assert.equal(peakLevel(0),0);assert.ok(Math.abs(peakDb(peakLevel(.5))-(-6.02))<.2);
  const copy=decodeAudioProfile(encodeAudioProfile(gated))!;assert.deepEqual([...copy.peaks],[...gated.peaks]);assert.deepEqual([...copy.power],[...gated.power]);
  assert.equal(decodeAudioProfile(new Uint8Array(40)),undefined,'a file that is not a profile is not read as one');
});

test('timeline loudness follows volume, fades, cuts, mute and solo',()=>{
  const asset=media('tone',30),profile=tone([[10,.1],[10,.05],[10,0]]),profiles=new Map([[asset.id,profile]]);
  const lufs=(p:Project)=>{const result=projectLoudness(p,profiles);assert.equal(result.state,'ready');return (result as {lufs:number}).lufs;};
  const loud=project([asset],[cut(asset,0,0,10)]);
  assert.ok(Math.abs(lufs(loud)-(-20))<.1);
  assert.ok(Math.abs(lufs(project([asset],[cut(asset,0,0,10,{volume:2})]))-(-13.98))<.1,'twice the volume is 6 dB more');
  assert.ok(Math.abs(lufs(project([asset],[cut(asset,0,10,10)]))-(-26.02))<.1,'the cut decides which part of the source counts');
  assert.ok(Math.abs(clipLoudness(cut(asset,5,10,10,{volume:2}),profile)!-(-20))<.1,'a clip is measured as it plays');
  // A long fade-out lowers the average a little; silence after the clip changes nothing.
  assert.ok(lufs(project([asset],[cut(asset,0,0,10,{fadeOut:8})]))<lufs(loud)-.5);
  assert.ok(Math.abs(lufs(project([asset],[cut(asset,0,0,10),cut(asset,10,20,10)]))-(-20))<.1);
  // Muted tracks and zero-volume clips do not count; a solo elsewhere silences this track.
  const muted=project([asset],[cut(asset,0,0,10)]);muted.tracks=muted.tracks.map(track=>track.id==='audio-1'?{...track,muted:true}:track);
  assert.equal(projectLoudness(muted,profiles).state,'none');
  assert.equal(projectLoudness(project([asset],[cut(asset,0,0,10,{volume:0})]),profiles).state,'none');
  assert.equal(projectLoudness(project([asset],[cut(asset,0,21,9)]),profiles).state,'silent');
  // Until the source's profile has arrived the readout waits; a source without one is left out.
  assert.equal(projectLoudness(loud,new Map(),true).state,'pending');
  assert.equal(projectLoudness(loud,new Map(),false).state,'none');
  assert.equal(timelinePower(loud,new Map()).missing,1);
});

test('waveform columns keep the detail of a long clip',()=>{
  // One loud 10 ms window inside 60 s of quiet: it must show up as one tall bar at any zoom.
  const peaks=new Uint8Array(6000).fill(peakLevel(.01));peaks[3000]=peakLevel(1);
  const profile={peaks,power:new Float32Array(600)},asset=media('long',60),clip=cut(asset,0,0,60);
  const whole=waveformColumns(profile,clip,0,60,300);
  assert.equal(whole.peak.length,300);assert.equal(whole.peak[150],1,'the spike is in its column');
  assert.ok(whole.peak[149]<.2&&whole.peak[151]<.2&&whole.peak[0]>0,'neighbours stay at the quiet level, above zero');
  // The body is the average level of the 0.2 s a column covers: the spike lifts it, but not to the top.
  assert.ok(whole.body[150]>.6&&whole.body[150]<.8,String(whole.body[150]));assert.ok(Math.abs(whole.body[0]-whole.peak[0])<1e-6,'a steady stretch has one level');
  const zoomed=waveformColumns(profile,clip,29.9,30.1,200);
  assert.equal([...zoomed.peak].filter(height=>height===1).length,10,'zoomed in, the 10 ms spike is 10 of 200 columns');
  assert.deepEqual([...zoomed.body],[...zoomed.peak],'at one peak per column the two layers agree');
  // The clip's volume moves the bars: +18 dB lifts the quiet level, a muted clip is flat.
  assert.ok(waveformColumns(profile,{...clip,volume:8},0,60,300).body[0]>whole.body[0]+.3);
  assert.equal(Math.max(...waveformColumns(profile,{...clip,volume:0},0,60,300).peak),0);
  // A trimmed, sped-up clip reads its own source range; outside the source there is nothing.
  assert.equal(waveformColumns(profile,cut(asset,0,20,10,{speed:2}),0,10,100).peak[50],1);
  assert.equal(Math.max(...waveformColumns(profile,cut(asset,0,70,5),0,5,50).peak),0);
});

test('a real file: the cached profile matches the EBU R128 meter and the status readout matches an export',{timeout:180000},async()=>{
  await fs.rm(root,{recursive:true,force:true});await fs.mkdir(root,{recursive:true});
  // Speech-like: pink noise switched between two levels with pauses, 24 s.
  const file=path.join(root,'voice.wav');
  await ff(['-f','lavfi','-i','anoisesrc=color=pink:r=48000:d=24:seed=7,volume=volume=\'if(lt(mod(t,6),2.5),0.5,if(lt(mod(t,6),5),0.12,0))\':eval=frame','-ac','2','-c:a','pcm_s16le',file]);
  const profile=await audioProfile(file,ctx),meter=await reference(file);
  assert.equal(profile.power.length,240);assert.equal(profile.peaks.length,2400);
  assert.ok(Math.abs(integratedLoudness(profile.power)!-meter)<.15,`profile ${integratedLoudness(profile.power)} vs meter ${meter}`);
  const cached=(await fs.readdir(ctx.cacheDir)).filter(name=>name.endsWith('-audio-profile.bin'));assert.equal(cached.length,1);
  const again=await audioProfile(file,ctx);assert.deepEqual([...again.power],[...profile.power]);
  // A project of cuts at different volumes: the readout against the exported audio.
  const asset=await probeMedia(file,ctx,undefined,{derivatives:false}),profiles=new Map([[asset.id,profile]]);
  const p=newProject();p.media=[asset];p.clips=[cut(asset,0,0,5,{volume:.5}),cut(asset,5,6,7,{volume:1.5}),cut(asset,12,13.5,6)];
  const settings:ExportSettings={outputPath:path.join(root,'mix.wav'),width:320,height:180,fps:30,format:'wav',codec:'h264',encoder:'cpu',quality:'high'};
  const exported=await reference(await renderProject(p,settings,ctx)),readout=projectLoudness(p,profiles);
  assert.equal(readout.state,'ready');
  assert.ok(Math.abs((readout as {lufs:number}).lufs-exported)<.4,`readout ${(readout as {lufs:number}).lufs} vs export ${exported}`);
});
