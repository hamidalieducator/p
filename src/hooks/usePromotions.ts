import {useCallback,useEffect,useRef,useState} from 'react';
import {getPromotionSettings,savePromotionSettings,searchPromotionDirectory,type OwnedUser} from '../services/ownedAccountClient';
import type {PromotionSettings,PromotionQuery} from '../services/promotionDirectory';

export function usePromotions(user:OwnedUser|undefined,online:boolean){
  const uid=user?.uid||'';
  const scope=useRef({uid,user,online,epoch:0});
  if(scope.current.uid!==uid||scope.current.user!==user)scope.current={uid,user,online,epoch:scope.current.epoch+1};
  else scope.current.online=online;
  const [loaded,setLoaded]=useState<{uid:string;settings:PromotionSettings}>();
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(false);
  const operation=useRef(0);const writing=useRef(false);
  const refresh=useCallback(async()=>{
    const s=scope.current;if(!s.user||!s.online||writing.current)return;
    const op=++operation.current;setLoading(true);setError('');
    try{const data=await getPromotionSettings(s.user);if(scope.current===s&&operation.current===op&&s.online)setLoaded(old=>old?.uid===s.uid&&JSON.stringify(old.settings)===JSON.stringify(data)?old:{uid:s.uid,settings:data});}
    catch(e){if(scope.current===s&&operation.current===op)setError(e instanceof Error?e.message:'Promotion settings unavailable.');}
    finally{if(scope.current===s&&operation.current===op)setLoading(false);}
  },[]);
  useEffect(()=>{operation.current++;writing.current=false;setLoaded(undefined);setError('');setLoading(false);if(uid&&online){void refresh();const timer=window.setInterval(()=>void refresh(),60_000);return()=>clearInterval(timer);}},[uid,user,online,refresh]);
  const save=async(updates:Partial<PromotionSettings>)=>{
    const s=scope.current;
    if(!s.user||!s.online)throw Error('Connect to the internet to change promotion settings.');
    if(writing.current)throw Error('A promotion setting is already being saved. Please try again.');
    writing.current=true;const op=++operation.current;setLoading(false);
    try{const next=await savePromotionSettings(s.user,updates);
      if(scope.current!==s||operation.current!==op||!s.online)throw Error('Your account or connection changed.');
      setLoaded({uid:s.uid,settings:next});return next;
    }finally{if(scope.current===s&&operation.current===op)writing.current=false;}
  };
  const search=async(query:PromotionQuery)=>{
    const s=scope.current;
    if(!s.user||!s.online)throw Error('Connect to the internet to search promotions.');
    const result=await searchPromotionDirectory(s.user,query);
    if(scope.current!==s||!scope.current.online)throw Error('Your account or connection changed.');
    return result;
  };
  return {settings:loaded?.uid===uid&&uid?loaded.settings:undefined,available:!!uid&&online,loading,error,refresh,save,search};
}
export type Promotions=ReturnType<typeof usePromotions>;
