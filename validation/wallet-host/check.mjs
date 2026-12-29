import {execFileSync} from 'node:child_process';
import {HDNodeWallet} from 'ethers';
import {verifySigned} from '../../gateway/transactions.mjs';
const raw = execFileSync(process.argv[2],{encoding:'utf8'}).trim();
const words = Array(11).fill('abandon').concat('about').join(' ');
const {address} = HDNodeWallet.fromPhrase(words,'TREZOR');
verifySigned(raw,{op:'aave_supply',chain_id:'84532',token:'USDC',amount:'1000000'},address,
    {nonce:'3',gas_limit:'200000',max_fee_per_gas:'50000000',max_priority_fee_per_gas:'1000000'});
console.log('Ethers verified Aave supply signed by the provisioned firmware vault at '+address);
