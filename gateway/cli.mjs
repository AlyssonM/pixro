import {readFile} from 'node:fs/promises';
import {getAddress} from 'ethers';
import {walletAddress, prepare, sign, broadcast, receipt, inspect, pools} from './rpc.mjs';

const [command, ...args] = process.argv.slice(2);
const json = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? v.toString() : v, 2);
const file = async path => JSON.parse(await readFile(path, 'utf8'));
async function main() {
  if (command === 'status' && !args.length) return {address:await walletAddress()};
  if (command === 'inspect' && (args.length === 1 || args.length === 2)) return inspect(args[0], args[1] ? getAddress(args[1]) : await walletAddress());
  if (command === 'pools' && !args.length) return pools();
  if (command === 'prepare' && args.length === 1) return prepare(await file(args[0]), await walletAddress());
  if (command === 'sign' && args.length === 1) return sign(await file(args[0]));
  if (command === 'broadcast' && args.length === 3 && args[1] === '--confirm') return broadcast(await file(args[0]), args[2]);
  if (command === 'receipt' && args.length === 2) return receipt(args[0], args[1]);
  throw new Error('Usage: node gateway/cli.mjs status | inspect CHAIN [ADDRESS] | pools | prepare PLAN.json | sign PLAN.json | broadcast SIGNED.json --confirm TX_HASH | receipt CHAIN TX_HASH');
}
main().then(v => process.stdout.write(json(v) + '\n')).catch(e => { process.stderr.write('Error: ' + e.message + '\n'); process.exitCode = 1; });
