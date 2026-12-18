import {useEffect,useRef,useState} from 'react';
import {loadChatWallpaper,prepareChatWallpaper,saveChatWallpaper} from '../services/chatWallpaper';

export function useChatWallpaper(ownerId:string){
  const [state,setState]=useState({ownerId:'',image:'',loading:true});
  const request=useRef(0);
  const activeOwner=useRef(ownerId);activeOwner.current=ownerId;
  useEffect(()=>{
    const ticket=++request.current;
    setState({ownerId,image:'',loading:!!ownerId});
    if(ownerId)void loadChatWallpaper(ownerId).then(image=>{
      if(ticket===request.current&&activeOwner.current===ownerId)setState({ownerId,image,loading:false});
    }).catch(()=>{if(ticket===request.current&&activeOwner.current===ownerId)setState({ownerId,image:'',loading:false});});
    return()=>{request.current++;};
  },[ownerId]);
  const change=async(file?:File)=>{
    if(!ownerId)throw Error('Sign in before changing the chat wallpaper.');
    const ticket=++request.current;
    const image=file?await prepareChatWallpaper(file):'';
    if(activeOwner.current!==ownerId||ticket!==request.current)throw Error('Account or wallpaper selection changed. Please try again.');
    await saveChatWallpaper(ownerId,image);
    if(activeOwner.current===ownerId&&ticket===request.current)setState({ownerId,image,loading:false});
  };
  return {image:state.ownerId===ownerId?state.image:'',loading:state.ownerId!==ownerId||state.loading,change};
}
