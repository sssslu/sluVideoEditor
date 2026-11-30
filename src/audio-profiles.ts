import {useEffect,useMemo,useSyncExternalStore} from 'react';
import type {MediaAsset} from '../shared/types';
import type {AudioProfile} from '../shared/audio-profile';

// Audio profiles by source identity, shared by everything that draws or measures sound. `null` means
// the source was asked for and has none (no audio, or unreadable), so it is not asked for again.
const store=new Map<string,AudioProfile|null>(),asked=new Set<string>(),listeners=new Set<()=>void>();
let version=0;
const identity=(media:MediaAsset)=>`${media.path}|${media.sourceRevision??''}|${media.duration}`;
const subscribe=(listener:()=>void)=>{listeners.add(listener);return ()=>{listeners.delete(listener);};};

function request(media:MediaAsset){
  const key=identity(media);if(asked.has(key))return;asked.add(key);
  const done=(profile:AudioProfile|null)=>{store.set(key,profile);version++;for(const listener of listeners)listener();};
  void window.studio.audioProfile(media).then(profile=>done(profile&&profile.peaks.length?{peaks:profile.peaks,power:profile.power}:null),()=>done(null));
}

/** Profiles of the project's sounding sources by media id, loaded in the background.
 * `loading` is true while any of them is still being read. */
export function useAudioProfiles(media:readonly MediaAsset[]):{profiles:ReadonlyMap<string,AudioProfile>;loading:boolean} {
  const seen=useSyncExternalStore(subscribe,()=>version);
  const audible=useMemo(()=>media.filter(asset=>asset.hasAudio&&asset.kind!=='image'),[media]);
  useEffect(()=>{for(const asset of audible)request(asset);},[audible]);
  return useMemo(()=>{
    const profiles=new Map<string,AudioProfile>();let loading=false;
    for(const asset of audible){const profile=store.get(identity(asset));if(profile)profiles.set(asset.id,profile);else if(profile===undefined)loading=true;}
    return {profiles,loading};
  // `seen` changes whenever a profile arrives.
  },[audible,seen]);
}
