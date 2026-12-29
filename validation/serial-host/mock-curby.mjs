import {chain} from '../../gateway/generate.mjs';
globalThis.fetch = async () => ({
  ok:true,
  json:async () => ({data:{content:{
    chain:{'/':chain}, index:42, payload:{
      stage:'randomness', round:1, timestamp:'2025-08-22T19:42:38Z',
      randomness:{'/':{bytes:Buffer.alloc(64,7).toString('base64').slice(0,-2)}}
    }
  }}})
});
