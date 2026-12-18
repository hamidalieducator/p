/** Back events unwind app-owned layers; they never sign out or close the app.
 * The explicit exit control is separate. A native host can dispatch the same
 * event for both the system Back button and the edge gesture. */
export const APP_BACK_EVENT='paksap:navigate-back';
const MARKER='__paksapNavigationV1';
type Handler=()=>boolean;
export function createBackStack(){
  const entries=new Map<symbol,{priority:number;handle:Handler}>();
  return {
    register(priority:number,handle:Handler){const id=Symbol();entries.set(id,{priority,handle});return()=>{entries.delete(id);};},
    back(){for(const entry of [...entries.values()].reverse().sort((a,b)=>b.priority-a.priority)){if(entry.handle())return true;}return false;}
  };
}
export const appBackStack=createBackStack();
export function requestAppBack(){return appBackStack.back();}

type BrowserHost=Pick<Window,'history'|'location'|'addEventListener'|'removeEventListener'>;
export function installAppBackNavigation(host:BrowserHost=window,back:()=>boolean=requestAppBack){
  const history=host.history;
  // One same-document guard, not a growing entry for each dialog. Preserve
  // existing state and URL (including invitations). Browsers still own the
  // ability to close a tab or leave the site through their own controls.
  const currentState=()=>history.state&&typeof history.state==='object'?history.state:{};
  const arm=()=>{
    if(host.location.pathname!=='/'&&host.location.pathname!=='/index.html')return;
    if(currentState()[MARKER]==='guard')return;
    try{
      history.replaceState({...currentState(),[MARKER]:'base'},'');
      history.pushState({...currentState(),[MARKER]:'guard'},'');
    }catch{/* Private browsing and browser policies can limit history writes. */}
  };
  const onPop=(event:Event)=>{
    const state=(event as PopStateEvent).state;
    if(state?.[MARKER]!=='base')return;
    back();arm();
  };
  const onNative=()=>{back();};
  const onEscape=(event:Event)=>{
    const key=event as KeyboardEvent;
    if(key.key==='Escape'&&!key.defaultPrevented&&!key.isComposing&&back())key.preventDefault();
  };
  // Arm on actual interaction because browsers may skip history entries
  // created before user activation. Existing guards survive document reloads.
  host.addEventListener('click',arm,true);
  host.addEventListener('popstate',onPop);
  host.addEventListener(APP_BACK_EVENT,onNative);
  host.addEventListener('keydown',onEscape);
  return()=>{
    host.removeEventListener('click',arm,true);
    host.removeEventListener('popstate',onPop);
    host.removeEventListener(APP_BACK_EVENT,onNative);
    host.removeEventListener('keydown',onEscape);
  };
}


// Only a native host can ask the operating system to return to its launcher.
// A normal browser may refuse window.close(); in that case leave the running
// React document entirely rather than showing a fake "closed" app screen.
type ExitHost=Pick<Window,'close'|'location'|'setTimeout'>;
export function closeBrowserApp(host:ExitHost=window){
  try{host.close();}catch{/* A browser may forbid script-initiated closure. */}
  host.setTimeout(()=>host.location.replace('/exit.html'),150);
}
