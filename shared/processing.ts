import type {Clip,MediaAsset,Project,SubtitleCue} from './types';
import {clipSourceSpan,clipSourceTime,clipTimelineTime} from './speed';
import {assertCaptionWords} from './captions';

export function clipMediaAvailable(clip:Clip,media:readonly MediaAsset[]):boolean {
  return clipMediaIds(clip).every(id=>media.some(asset=>asset.id===id));
}
export function clipMediaIds(clip:Clip):string[] {
  return [...new Set([clip.mediaId,clip.reversal?.sourceMediaId,clip.reversal?.derivedMediaId,clip.compound?.derivedMediaId,...(clip.compound?.clips.flatMap(clipMediaIds)||[])].filter((id):id is string=>!!id))];
}

/** The fields whose changes invalidate analysis of a selected source interval. */
export function sameSourceInterval(a:Clip,b:Clip):boolean {
  return a.mediaId===b.mediaId&&a.in===b.in&&a.duration===b.duration&&a.speed===b.speed&&JSON.stringify(a.speedCurve)===JSON.stringify(b.speedCurve)&&JSON.stringify(a.reversal)===JSON.stringify(b.reversal);
}
export function sourceCuesToTimeline(clip:Clip,cues:SubtitleCue[]):SubtitleCue[] {
  const end=clipSourceTime(clip,clip.duration);
  return cues.flatMap(cue=>{
    if(!Number.isFinite(cue.start)||!Number.isFinite(cue.end)||cue.end<=cue.start)return [];
    if(cue.words)assertCaptionWords(cue.text,cue.words,cue.start,cue.end);
    const sourceStart=Math.max(clip.in,cue.start),sourceEnd=Math.min(end,cue.end);
    if(sourceEnd<=sourceStart)return [];
    const timeline=(time:number)=>clip.start+clipTimelineTime(clip,time);
    const mapped:SubtitleCue={text:cue.text,start:timeline(sourceStart),end:timeline(sourceEnd)};
    if(cue.words){
      // The inverse source clock is nonlinear: map every boundary independently.
      const words=cue.words.flatMap(word=>{
        const start=Math.max(sourceStart,word.start),finish=Math.min(sourceEnd,word.end);
        return finish>start?[{...word,start:timeline(start),end:timeline(finish)}]:[];
      });
      if(words.length)mapped.words=words;
    }
    return [mapped];
  });
}

export function reversalSource(project:Project,clip:Clip){
  const media=project.media.find(m=>m.id===clip.mediaId),duration=clipSourceSpan(clip);
  if(!media||!['video','audio'].includes(media.kind)||clip.reversal)throw new Error('역재생할 영상 또는 오디오 클립을 선택하세요.');
  if(clip.in+duration>media.duration+.002)throw new Error('역재생 구간이 원본 범위를 벗어났습니다.');
  return {media,start:clip.in,duration};
}
/** Applying a processed source preserves the current timeline placement and all effects. */
export function applyReversal(clip:Clip,media:MediaAsset):Clip {
  if(!clip.mediaId||clip.reversal)throw new Error('이미 역재생 중이거나 원본이 없는 클립입니다.');
  return {...clip,mediaId:media.id,in:0,reversal:{sourceMediaId:clip.mediaId,sourceIn:clip.in,sourceDuration:clipSourceSpan(clip),derivedMediaId:media.id}};
}
/** Reverse the selected source interval back into forward order. Timeline
 * effects/rate curves stay attached; trims select the opposite original end. */
export function restoreReversal(clip:Clip):Clip {
  const state=clip.reversal;if(!state)return clip;
  if(clip.mediaId!==state.derivedMediaId)throw new Error('역재생 원본 연결이 일치하지 않습니다.');
  const offset=state.sourceDuration-clip.in-clipSourceSpan(clip);
  if(offset<-.002||clip.in<0)throw new Error('클립 구간이 역재생 원본 범위를 벗어났습니다.');
  return {...clip,mediaId:state.sourceMediaId,in:state.sourceIn+Math.max(0,offset),reversal:undefined};
}
