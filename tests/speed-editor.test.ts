import test from 'node:test';
import assert from 'node:assert/strict';
import {newClip,newProject,trimClip,splitClip} from '../shared/project';
import type {MediaAsset,SpeedPoint} from '../shared/types';
import {clipSourceSpan,clipSourceTime,clipTimelineTime,speedCurveMean} from '../shared/speed';
import {changeClipSpeed} from '../src/editor';
import {sourceTime} from '../src/preview/math';
import {assertProject} from '../shared/validation';

// Speed curves are no longer edited in the app; a clip from an older project may still carry one.
const ramp:SpeedPoint[]=[{position:0,speed:.5},{position:.5,speed:2},{position:1,speed:.5}];
const near=(actual:number,expected:number)=>assert.ok(Math.abs(actual-expected)<1e-8,`${actual} !== ${expected}`);
test('a constant speed replaces a speed curve and keeps the exact source interval',()=>{
  const curved={...newClip('text-1'),start:2,in:7,duration:9.6,speed:2,speedCurve:ramp};
  near(speedCurveMean(ramp),1.25);near(clipSourceSpan(curved),12);assertProject({...newProject(),clips:[curved]});
  const constant=changeClipSpeed(curved,3,30);assert.equal(constant.speedCurve,undefined);assert.equal(constant.speed,3);assert.equal(constant.in,7);near(constant.duration,4);near(clipSourceSpan(constant),12);
  assert.equal(curved.speedCurve,ramp);assert.equal(curved.duration,9.6);
});
test('retiming keeps normalized motion and fade envelope positions',()=>{
  const clip={...newClip('text-1'),duration:4,fadeIn:.4,fadeOut:.8,sourceClipOffset:2,sourceClipDuration:8,keyframes:[{time:0,x:0,y:0,scale:1,opacity:1,rotation:0},{time:3,x:20,y:0,scale:1,opacity:1,rotation:0}]};
  const next=changeClipSpeed(clip,.5,30);near(next.duration,8);near(next.keyframes[1].time,6);near(next.fadeIn,.8);near(next.fadeOut,1.6);near(next.sourceClipOffset!,4);near(next.sourceClipDuration!,16);
  assertProject({...newProject(),clips:[next]});
});
test('a speed that makes the clip too short or too long is rejected without modifying the clip',()=>{
  const clip={...newClip('text-1'),duration:1/30},before=JSON.stringify(clip);
  assert.throws(()=>changeClipSpeed(clip,16,30),/최소 길이/);
  for(const bad of [0,-1,NaN,Infinity])assert.throws(()=>changeClipSpeed(clip,bad,30),/10~50000%/);
  assert.equal(JSON.stringify(clip),before);
  assert.throws(()=>changeClipSpeed({...clip,start:86399,duration:1},.1,30),/24시간/);
});
test('a curved clip keeps its source span through split, trim and a constant speed',()=>{
  const clip={...newClip('text-1'),duration:6.4,in:3,speedCurve:ramp},pieces=splitClip(clip,clip.start+clip.duration*.4)!;
  near(clipSourceSpan(clip),8);near(clipSourceTime(pieces[0],pieces[0].duration),pieces[1].in);
  const trimmed=trimClip(pieces[1],.2,pieces[1].duration-.1),span=clipSourceSpan(trimmed),next=changeClipSpeed(trimmed,2,30);
  near(clipSourceSpan(next),span);near(next.in,trimmed.in);assert.equal(next.speedCurve,undefined);assertProject({...newProject(),clips:[next]});
});
test('preview converts global timeline seeks to the quadratic source clock',()=>{
  const clip={...newClip('video-1'),start:5,in:10,duration:4,speed:1,speedCurve:[{position:0,speed:1},{position:1,speed:3}]};
  const media:MediaAsset={id:'media',path:'C:\\video.mp4',name:'video',kind:'video',duration:30,width:1920,height:1080,fps:30,hasAudio:true};
  near(sourceTime(clip,7,media),13);near(sourceTime(clip,5,media),10);near(sourceTime(clip,9,media),18);
  near(clipTimelineTime(clip,13),2);near(clipTimelineTime(clip,0),-10);near(clipTimelineTime(clip,21),5);
});
