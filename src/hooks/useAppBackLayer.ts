import {useEffect,useRef} from 'react';
import {appBackStack} from '../services/appNavigation';
/** Latest-state callback; one registration while a layer is active. Higher
 * priority wins, then most recently registered for equal priorities. */
export function useAppBackLayer(active:boolean,priority:number,handle:()=>boolean){
  const current=useRef(handle);current.current=handle;
  useEffect(()=>{if(active)return appBackStack.register(priority,()=>current.current());},[active,priority]);
}
