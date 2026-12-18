/** Serialize asynchronous encryption and persistence, not the UI. A failed
 * message must not prevent the next one from being processed. */
export class MessageSendQueue {
  private tail:Promise<void>=Promise.resolve();
  run<T>(task:()=>Promise<T>):Promise<T>{
    const result=this.tail.then(task);
    this.tail=result.then(()=>{},()=>{});
    return result;
  }
}
