import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
const css=readFileSync('src/theme.css','utf8');
function palette(theme:'light'|'dark'){
  const block=css.split(theme==='dark'?':root {':':root[data-paksap-theme="light"] {')[1].split('}')[0];
  return Object.fromEntries(Array.from(block.matchAll(/--ps-([\w-]+):\s*(#[\da-f]+)/gi),match=>[match[1],match[2]]));
}
function luminance(hex:string){
  const value=hex.slice(1);const full=value.length===3?[...value].map(x=>x+x).join(''):value;
  const [r,g,b]=[0,2,4].map(i=>{const c=parseInt(full.slice(i,i+2),16)/255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4;});
  return r*.2126+g*.7152+b*.0722;
}
function ratio(a:string,b:string){const [low,high]=[luminance(a),luminance(b)].sort((x,y)=>x-y);return (high+.05)/(low+.05);}
test('both theme palettes preserve 4.5:1 contrast on every main text surface, selected rows and outgoing bubbles',()=>{
  for(const theme of ['light','dark'] as const){
    const p=palette(theme);
    for(const background of ['canvas','surface','control','raised','selected','outgoing']){
      for(const foreground of ['text','secondary','muted','accent']) assert.ok(ratio(p[background],p[foreground])>=4.5,`${theme} ${background} / ${foreground}`);
    }
    for(const [background,foreground] of [['primary','on-primary'],['primary-hover','on-primary'],['danger-surface','danger'],['toast','toast-text']])assert.ok(ratio(p[background],p[foreground])>=4.5,`${theme} ${background} / ${foreground}`);
  }
  assert.equal(palette('light')['chat-canvas'],'#fff');
  assert.equal(palette('dark')['chat-canvas'],'#0b1422');
});
test('every legacy arbitrary color class, including hover, focus and alpha, has a theme role',()=>{
  const files=(dir:string):string[]=>readdirSync(dir,{withFileTypes:true}).flatMap(f=>f.isDirectory()?files(join(dir,f.name)):f.name.endsWith('.tsx')?[join(dir,f.name)]:[]);
  const selectors=css.toLowerCase();
  for(const filename of [...files('src'),'index.html']){
    const code=readFileSync(filename,'utf8');
    const tokens=code.matchAll(/(?:[\w-]+:)*\b(?:bg|text|border|ring|outline|accent|fill|stroke|from|to|via|decoration|divide)-\[#[\da-f]{3,8}\](?:\/\d+)?/gi);
    for(const match of tokens)assert.ok(selectors.includes('[class~="'+match[0].toLowerCase()+'" i]'),`Unmapped palette class ${match[0]} in ${filename}`);
  }
});

import {monogramDetails} from '../src/components/MonogramAvatar';
test('faceted monogram initials are consistent, varied and readable, including unknown names',()=>{
  assert.equal(monogramDetails(' Alice ').letter,'A');assert.equal(monogramDetails('bob').letter,'B');assert.equal(monogramDetails('').letter,'?');
  assert.deepEqual(monogramDetails('Alice'),monogramDetails('Ahmed'));
  assert.notDeepEqual(monogramDetails('A').colors,monogramDetails('B').colors);
  for(const initial of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ?')for(const color of monogramDetails(initial).colors)assert.ok(ratio(color,'#fff')>=4.5,`${initial}: ${color}`);
});
