const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const path = require('node:path');
const {Interface, getAddress} = require('ethers');
const root = path.resolve(__dirname, '..');
const wsl = p => '/mnt/' + p[0].toLowerCase() + p.slice(2).replace(/\\/g, '/');
const component = path.join(root, 'components', 'agent_policy');
const files = [path.join(component,'agent_policy.c'),path.join(__dirname,'policy_fixture.c')];
const run = (exe,args) => {
  const r = spawnSync(exe,args,{encoding:'utf8'});
  if (r.status !== 0) throw Error(r.stderr || r.error || 'process failed');
  return r.stdout;
};
run('wsl.exe',['-d','Ubuntu','--','gcc','-std=c11','-Wall','-Wextra','-Werror','-I'+wsl(path.join(component,'include')),...files.map(wsl),'-o','/tmp/agent-policy-test']);
const lines = run('wsl.exe',['-d','Ubuntu','--','/tmp/agent-policy-test']).trimEnd().split(/\r?\n/);
const A = '0x0100000000000000000000000000000000000000';
const D = '0x0200000000000000000000000000000000000000';
const U = '0x1c7d4b196cb0c7b01d743fbc6116a902379c7238';
const W = '0xfff9976782d46cc05630d1f6ebab18b2324d6b14';
const B = '0xba50cd2a20f6da35d788639e581bca8d0b5d4d5f';
const P = '0x8bab6d1b75f19e9ed9fce8b9bd338844ff79ae27';
const M = '0x1238536071e1c677a632429e3655c799b22cda52';
const R = '0x3bfa4769fb09eefc5a80d6e87c3b9c650f7ae48e';
const L = '0x810d46f9a9027e28f9b01f75e2bdde839da61115';
const iface = new Interface([
 'function transfer(address,uint256)', 'function approve(address,uint256)',
 'function supply(address,uint256,address,uint16)', 'function withdraw(address,uint256,address)',
 'function borrow(address,uint256,uint256,uint16,address)', 'function repay(address,uint256,uint256,address)',
 'function exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))',
 'function multicall(uint256,bytes[])',
 'function mint((address,address,uint24,int24,int24,uint256,uint256,uint256,uint256,address,uint256))',
 'function increaseLiquidity((uint256,uint256,uint256,uint256,uint256,uint256))',
 'function decreaseLiquidity((uint256,uint128,uint256,uint256,uint256))',
 'function collect((uint256,address,uint128,uint128))',
 'function deposit() payable', 'function withdraw(uint256)'
]);
const enc = (f,v) => iface.encodeFunctionData(f,v).slice(2);
const swap = '0x'+enc('exactInputSingle',[[U,W,3000,A,100,90,0]]);
const expected = [
 [D,'','100'], [U,enc('transfer',[D,100]),'0'], [B,enc('approve',[P,100]),'0'],
 [P,enc('supply',[B,100,A,0]),'0'], [P,enc('withdraw(address,uint256,address)',[B,100,A]),'0'],
 [R,enc('multicall',[1800000300,[swap]]),'0'],
 [M,enc('mint',[[U,W,3000,-60,60,100,200,90,180,A,1800000300]]),'0'],
 [M,enc('increaseLiquidity',[[7,100,200,90,180,1800000300]]),'0'],
 [M,enc('decreaseLiquidity',[[7,30,90,180,1800000300]]),'0'],
 [M,enc('collect',[[7,A,(1n<<128n)-1n,(1n<<128n)-1n]]),'0'],
 [P,enc('borrow',[L,100,2,0,A]),'0'],
 [P,enc('repay',[L,100,2,A]),'0'],
 [L,enc('approve',[P,100]),'0'],
 [W,enc('deposit',[]),'1000000000000000'],
 [W,enc('withdraw(uint256)',[500000000000000n]),'0']
];
assert.equal(lines.length, expected.length);
lines.forEach((line,i) => {
 const [op,to,data,value] = line.split(' ');
 assert.equal(+op,i);
 assert.deepEqual(['0x'+to,data,value],expected[i], 'operation '+i);
});
console.log('Policy rejection tests and all 15 ABI comparisons passed.');
