import test from 'node:test';
import assert from 'node:assert/strict';
import {COUNTRY_CODES,WORLDWIDE,DEFAULT_BROWSE,MAX_REEL_BYTES,isReelVideo,matchesStatusBrowse,validStatusArea,validStatusBrowse,validStatusDiscoveryMeta,statusDiscoveryMeta,type StatusBrowseFilter} from '../src/services/statusDiscovery.ts';
const pakistan={country:'PK',region:'',city:''},punjab={country:'PK',region:'Punjab',city:''},rawalpindi={country:'PK',region:'Punjab',city:'Rawalpindi'},lahore={...rawalpindi,city:'Lahore'};
const filter:StatusBrowseFilter={area:rawalpindi,includeWorldwide:false};
test('country, province and city targeting, including country-wide posts and optional worldwide posts',()=>{
  assert.equal(new Set(COUNTRY_CODES).size,249);
  for(const area of [pakistan,punjab,rawalpindi,{...rawalpindi,region:'PUNJAB',city:'rawalpindi'}])assert.equal(matchesStatusBrowse({area},filter),true);
  for(const area of [lahore,{...rawalpindi,country:'GB'},{...rawalpindi,region:'Sindh'},WORLDWIDE])assert.equal(matchesStatusBrowse({area},filter),false);
  assert.equal(matchesStatusBrowse({},DEFAULT_BROWSE),true);
  assert.equal(matchesStatusBrowse({}, {...filter,includeWorldwide:true}),true);
  assert.equal(matchesStatusBrowse({area:lahore},{area:pakistan,includeWorldwide:false}),true);
});
test('reject malformed country, area and category metadata; strip unrelated fields',()=>{
  for(const a of [{country:'ALL',region:'',city:''},{country:'',region:'Punjab',city:''},{country:'PK',region:' Punjab ',city:''},{country:'PK',region:'',city:'a\nB'}])assert.equal(validStatusArea(a),false);
  assert.equal(validStatusArea(rawalpindi),true);
  assert.equal(validStatusBrowse({...filter,kind:'reel',category:'Education'}),true);
  assert.equal(validStatusBrowse({...filter,kind:'update',category:'Education'}),false);
  assert.equal(validStatusDiscoveryMeta({kind:'reel'}),false);
  assert.equal(validStatusDiscoveryMeta({kind:'reel',category:'Education',area:rawalpindi}),true);
  assert.deepEqual(statusDiscoveryMeta({area:{...rawalpindi,extra:'not forwarded'} as typeof rawalpindi,kind:'update'}),{area:rawalpindi,kind:'update'});
});
test('reel discovery isolates content types and validates media size',()=>{
  const reel={area:rawalpindi,kind:'reel' as const,category:'Education' as const};
  assert.equal(matchesStatusBrowse(reel,{...filter,kind:'reel',category:'Education'}),true);
  assert.equal(matchesStatusBrowse(reel,{...filter,kind:'reel',category:'Sports'}),false);
  assert.equal(matchesStatusBrowse(reel,{...filter,kind:'update'}),false);
  assert.equal(matchesStatusBrowse({}, {...DEFAULT_BROWSE,kind:'update'}),true);
  assert.equal(isReelVideo('video/mp4',MAX_REEL_BYTES),true);
  assert.equal(isReelVideo('video/mp4',MAX_REEL_BYTES+1),false);
  assert.equal(isReelVideo('image/png',1024),false);
});
