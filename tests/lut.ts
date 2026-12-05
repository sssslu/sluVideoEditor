import {encodeLutData} from '../shared/color';
import type {ColorLut} from '../shared/types';

/** The identity 3D LUT of the given size, red changing fastest as in a .cube file. */
export const identityLut=(id:string,size=2):ColorLut=>({id,name:'RGB test',size,domainMin:[0,0,0],domainMax:[1,1,1],encoding:'f32le',
  data:encodeLutData(Array.from({length:size**3},(_,i)=>[i%size/(size-1),Math.floor(i/size)%size/(size-1),Math.floor(i/size/size)/(size-1)]).flat())});
