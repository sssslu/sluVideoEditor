import test from 'node:test';
import assert from 'node:assert/strict';
import {settleIntoGap} from '../src/timeline-model';
import {newClip} from '../shared/project';
import type {Clip} from '../shared/types';

const clip=(id:string,start:number,duration:number,trackId='video-1'):Clip=>({...newClip(trackId),id,start,duration,text:undefined});
const none=new Set<string>();

test('a block dropped over a hole that holds it goes into the hole',()=>{
  // The hole a 3 s clip left between two neighbours: 2..5.
  const packed=[clip('a',0,2),clip('b',5,4)];
  assert.equal(settleIntoGap(packed,'video-1',1.2,3,none),2,'overlapping the clip before');
  assert.equal(settleIntoGap(packed,'video-1',2.9,3,none),2,'overlapping the clip after');
  assert.equal(settleIntoGap(packed,'video-1',2,3,none),2,'already in place');
  // The case from the report: the end snapped to the far edge of a short neighbour.
  const short=[clip('a',68.6,1.7333),clip('b',70.3333,1.5667),clip('c',77.4,3)];
  assert.ok(Math.abs(settleIntoGap(short,'video-1',70.3333,5.5,none)-71.9)<1e-6);
  // A longer hole: the nearest position inside it, against the neighbour that was overlapped.
  const wide=[clip('a',0,2),clip('b',8,1)];
  assert.equal(settleIntoGap(wide,'video-1',1.5,3,none),2);
  assert.equal(settleIntoGap(wide,'video-1',6,3,none),5);
  assert.equal(settleIntoGap(wide,'video-1',3,3,none),3,'free inside the hole: untouched');
  // Nothing after the hole.
  assert.equal(settleIntoGap([clip('a',0,2)],'video-1',1,3,none),2);
  // A hole that is the block's length up to rounding takes it at its start.
  const rounded=[clip('a',0,2),clip('b',2+3-1e-9,4)];
  assert.equal(settleIntoGap(rounded,'video-1',2.4,3,none),2);
});

test('a deliberate overlap is left alone, to stack on another track',()=>{
  const packed=[clip('a',0,2),clip('b',5,4)];
  assert.equal(settleIntoGap(packed,'video-1',.2,3,none),.2,'middle over the clip before');
  assert.equal(settleIntoGap(packed,'video-1',4.5,3,none),4.5,'middle over the clip after');
  const tight=[clip('a',0,2),clip('b',4,5)];
  assert.equal(settleIntoGap(tight,'video-1',1.6,3,none),1.6,'the hole is too short for the block');
  // Clips being moved and clips on other tracks are not obstacles.
  assert.equal(settleIntoGap([clip('a',0,2),clip('moving',1,3)],'video-1',2.5,3,new Set(['moving'])),2.5);
  assert.equal(settleIntoGap([clip('a',0,2,'video-2')],'video-1',1,3,none),1);
});
