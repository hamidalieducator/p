import type {CSSProperties} from 'react';

// Rich jewel tones on a blue-led palette. Every shade preserves white-letter
// contrast; names of the same initial retain their signature tone.
const palettes=[
  ['#1955a6','#102e69'],['#4247a2','#28245c'],['#855092','#4b275f'],
  ['#9a355b','#642247'],['#805019','#503115'],['#365aa9','#222c73'],
  ['#3158a2','#16365e'],['#753e93','#422259'],['#a13b42','#64262e'],
  ['#256590','#173753']
] as const;
export function monogramDetails(name:string){
  const first=Array.from(name.trim())[0]||'?';
  const letter=Array.from(first.toLocaleUpperCase())[0]||'?';
  const index=(letter.codePointAt(0)||0)%palettes.length;
  return {letter,colors:palettes[index]};
}
export function MonogramAvatar({name}:{name:string}){
  const {letter,colors}=monogramDetails(name);
  return <span aria-hidden="true" className="paksap-monogram" style={{'--monogram-hi':colors[0],'--monogram-lo':colors[1]} as CSSProperties}><span>{letter}</span></span>;
}
