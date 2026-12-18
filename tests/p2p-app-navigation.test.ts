import test from 'node:test';
import assert from 'node:assert/strict';
import {createBackStack,installAppBackNavigation,APP_BACK_EVENT,closeBrowserApp} from '../src/services/appNavigation';

test('back walks foremost layers in order and never invokes an exit at root',()=>{
  const stack=createBackStack(),closed:string[]=[];
  const home=stack.register(0,()=>false);
  const modal=stack.register(50,()=>{closed.push('modal');modal();return true;});
  const profile=stack.register(20,()=>{closed.push('profile');profile();return true;});
  const chat=stack.register(10,()=>{closed.push('chat');chat();return true;});
  assert.equal(stack.back(),true);
  assert.equal(stack.back(),true);
  assert.equal(stack.back(),true);
  for(let i=0;i<5;i++)assert.equal(stack.back(),false);
  assert.deepEqual(closed,['modal','profile','chat']);home();
});
test('equal priority layers unwind last-opened first, busy handler consumes Back',()=>{
  const stack=createBackStack();let a=0,b=0;
  const outer=stack.register(40,()=>{a++;return true;});
  const inner=stack.register(40,()=>{b++;return true;});
  assert.equal(stack.back(),true);assert.equal(stack.back(),true);
  assert.equal(a,0);assert.equal(b,2);inner();
  assert.equal(stack.back(),true);assert.equal(a,1);outer();
});
test('history guard remains bounded and native back dispatches without closing or changing the route',()=>{
  const bus=new EventTarget();
  const entries:unknown[]=[{invite:'preserved'}];let index=0,backs=0;
  const history={
    get state(){return entries[index];},
    replaceState(state:unknown){entries[index]=state;},
    pushState(state:unknown){entries.splice(index+1);entries.push(state);index++;},
  };
  const host={history,location:{pathname:'/'},addEventListener:bus.addEventListener.bind(bus),removeEventListener:bus.removeEventListener.bind(bus)} as unknown as Window;
  const cleanup=installAppBackNavigation(host,()=>{backs++;return true;});
  bus.dispatchEvent(new Event('click'));assert.equal(entries.length,2);
  bus.dispatchEvent(new Event('click'));assert.equal(entries.length,2);
  for(let i=0;i<4;i++){
    index=0;const event=new Event('popstate');Object.defineProperty(event,'state',{value:entries[index]});
    bus.dispatchEvent(event);assert.equal(entries.length,2);assert.equal(index,1);
  }
  assert.equal((history.state as {invite:string}).invite,'preserved');
  bus.dispatchEvent(new Event(APP_BACK_EVENT));assert.equal(backs,5);
  cleanup();bus.dispatchEvent(new Event(APP_BACK_EVENT));assert.equal(backs,5);
});

test('browser exit attempts native window closure then leaves the running app',()=>{
  const calls:string[]=[];
  let callback:(()=>void)|undefined;
  const host={
    close(){calls.push('close');throw new Error('Browser disallowed closure');},
    setTimeout(fn:()=>void){callback=fn;return 1;},
    location:{replace(url:string){calls.push(url);}},
  } as unknown as Window;
  closeBrowserApp(host);
  assert.deepEqual(calls,['close']);
  callback!();
  assert.deepEqual(calls,['close','/exit.html']);
});
