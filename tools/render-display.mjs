import {deflateSync,crc32} from 'node:zlib';
import {readFileSync,writeFileSync} from 'node:fs';
const num=n=>{const b=Buffer.alloc(4); b.writeUInt32BE(n); return b};
function chunk(type,data){
  const all=Buffer.concat([Buffer.from(type),data]);
  return Buffer.concat([num(data.length),all,num(crc32(all))]);
}
const names=['open','locked','agent','setup','lock','pair','exit','unlock','back','import','pin','review'];
const frames=names.map(n=>readFileSync('build/'+n+'.rgb'));
function png(width,height,at) {
  const buf=Buffer.alloc((3*width+1)*height);
  for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
    const [i,u,v]=at(x,y);
    if(i>=0) frames[i].copy(buf,y*(width*3+1)+1+x*3,(v*240+u)*3,(v*240+u+1)*3);
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),
    chunk('IHDR',Buffer.concat([num(width),num(height),Buffer.from([8,2,0,0,0])])),
    chunk('IDAT',deflateSync(buf)),chunk('IEND',Buffer.alloc(0))]);
}
const data=Object.fromEntries(names.map((name,i)=>[name,'data:image/png;base64,'+png(240,135,(x,y)=>[i,x,y]).toString('base64')]));
const template=readFileSync('tools/display.template.html','utf8');
writeFileSync('docs/display.html',template.replace('/*FRAMES*/',JSON.stringify(data)));
writeFileSync('docs/display.png',png(984,564,(x,y)=>{
  const u=x%496,v=y%286;
  return [u>=480||v>=270?-1:[0,1,4,11][Math.floor(y/286)*2+Math.floor(x/496)],u>>1,v>>1];
}));
if (process.argv.includes('--extension')) {
  writeFileSync('extension/brand.png',png(94,20,(x,y)=>[0,x+10,y+4]));
  writeFileSync('extension/bot.png',png(128,128,(x,y)=>[0,7+(x>>2), (y>>2)]));
}
