import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Wallet, Transaction, TypedDataEncoder, Signature, hashMessage, toUtf8Bytes, verifyMessage, verifyTypedData} from 'ethers';
import {buildRequest} from '../gateway/transactions.mjs';

// Disposable interoperability fixture. No network or serial I/O.
const signer = new Wallet('0x' + '42'.repeat(32));
const recipient = '0x' + '11'.repeat(20);
const base = '84532', eth = '11155111', deadline = '1700000300';
const fixtures = [
  {op:'native_transfer',chain_id:eth,recipient,amount:'100'},
  {op:'erc20_transfer',chain_id:base,token:'USDC',recipient,amount:'10'},
  {op:'approve',chain_id:base,token:'USDC',fee:1,amount:'1000'},
  {op:'aave_supply',chain_id:base,token:'USDC',amount:'1000'},
  {op:'aave_withdraw',chain_id:base,token:'USDC',amount:'1000'},
  {op:'uni_swap',chain_id:eth,token:'USDC',token_out:'WETH',fee:3000,amount:'1000',min_amount:'100',deadline},
  {op:'uni_mint',chain_id:eth,token:'USDC',token_out:'WETH',fee:3000,tick_lower:-120,tick_upper:60,
   amount:'1000',amount2:'1000',min_amount:'995',min_amount2:'995',deadline},
  {op:'uni_increase',chain_id:eth,token:'USDC',token_out:'WETH',fee:3000,position_id:'1',amount:'1000',amount2:'1000',min_amount:'995',min_amount2:'995',deadline},
  {op:'uni_decrease',chain_id:eth,token:'USDC',token_out:'WETH',fee:3000,position_id:'1',liquidity:'100',min_amount:'1',min_amount2:'1',deadline},
  {op:'uni_collect',chain_id:eth,token:'USDC',token_out:'WETH',fee:3000,position_id:'1',deadline},
  {op:'aave_borrow',chain_id:base,token:'LINK',amount:'100'},
  {op:'aave_repay',chain_id:base,token:'LINK',amount:'100'},
  {op:'approve',chain_id:base,token:'LINK',fee:1,amount:'100'},
  {op:'weth_wrap',chain_id:eth,amount:'1000000000000000'},
  {op:'weth_unwrap',chain_id:eth,amount:'500000000000000'}
];
const txFields = {block_time:'1700000000',nonce:'1',gas_limit:'150000',max_fee_per_gas:'50000000',max_priority_fee_per_gas:'1000000'};
function bytes(hex) {
  assert.match(hex, /^0x([0-9a-fA-F]{2})+$/);
  return '{' + hex.slice(2).match(/../g).map(x => '0x' + x).join(',') + '}';
}
const parts = [`
#include <assert.h>
#include <string.h>
#include "agent_policy.h"
#include "evm1559.h"
struct sig {uint8_t parity, r[32], s[32];};
static bool sign_fixture(void *ctx, const uint8_t digest[32], uint8_t *p, uint8_t r[32], uint8_t s[32]) {
  const struct sig *sig=ctx; (void)digest;
  *p=sig->parity; memcpy(r,sig->r,32); memcpy(s,sig->s,32); return true;
}
int main(void) {
  const uint8_t owner[20]=${bytes(signer.address)};
`];
for (const plan of fixtures) {
  const {request,tx} = buildRequest(plan,signer.address,{...txFields,gas_limit: plan.op==='native_transfer' ? '21000' : '150000'});
  const raw = await signer.signTransaction(tx);
  const reference = Transaction.from(raw);
  const fields = Object.entries(request).filter(([k])=>k!=='op' && k!=='block_time').map(([k,v]) => {
    if (['token','token_out','recipient'].includes(k)) return '.'+k+'='+bytes(v);
    assert.match(String(v),/^-?[0-9]+$/);
    return '.'+k+'='+v;
  });
  const enumName = 'AP_' + plan.op.toUpperCase();
  parts.push(`{
    ap_request_t req={.op=${enumName},${fields.join(',')}};
    ap_tx_t out={0}; assert(ap_build(&req,owner,1700000000,&out));
    evm1559_call_t call={"${plan.chain_id}","1","1000000","50000000","${request.gas_limit}",out.to,"${tx.value}",out.data,out.data_len};
    assert(out.value==${tx.value});
    evm1559_prepared_t pre; assert(evm1559_prepare_call(&call,&pre)==EVM1559_OK);
    uint8_t digest[]=${bytes(reference.unsignedHash)};
    assert(!memcmp(digest,pre.review_digest,32));
    struct sig sig={${reference.signature.yParity},${bytes(reference.signature.r)},${bytes(reference.signature.s)}};
    evm1559_crypto_backend_t backend={&sig,sign_fixture};
    uint8_t expected[]=${bytes(raw)}, actual[EVM1559_MAX_RAW_TX_SIZE]; size_t len=0;
    assert(evm1559_sign_prepared(&pre,digest,&backend,actual,sizeof(actual),&len)==EVM1559_OK);
    assert(len==sizeof(expected) && !memcmp(expected,actual,len));
  }`);
}
{
  /* EIP-191 personal_sign digest + 65-byte low-S signature interop */
  const msg = toUtf8Bytes('app.uniswap.org wants you to sign in with your Ethereum account:\n' + signer.address + '\n\nURI: https://app.uniswap.org\nNonce: 42');
  const expectedDigest = hashMessage(msg);
  const sigHex = await signer.signMessage(msg);
  const parsedSig = Signature.from(sigHex);
  assert.equal(verifyMessage(msg, sigHex), signer.address);
  parts.push(`{
    const uint8_t m[] = ${bytes('0x' + Buffer.from(msg).toString('hex'))};
    uint8_t digest[32], expected[] = ${bytes(expectedDigest)}, sig_out[65], expected_sig[] = ${bytes(sigHex)};
    assert(evm_personal_sign_digest(m, sizeof(m), digest));
    assert(!memcmp(digest, expected, 32));
    struct sig sig = {${parsedSig.yParity}, ${bytes(parsedSig.r)}, ${bytes(parsedSig.s)}};
    evm1559_crypto_backend_t backend = {&sig, sign_fixture};
    assert(evm1559_sign_digest_eth(digest, &backend, sig_out) == EVM1559_OK);
    assert(!memcmp(sig_out, expected_sig, 65));
    assert(sig_out[64] == 27 || sig_out[64] == 28);
    /* Empty message digest check */
    uint8_t empty_digest[32], expected_empty[] = ${bytes(hashMessage(new Uint8Array()))};
    assert(evm_personal_sign_digest(NULL, 0, empty_digest));
    assert(!memcmp(empty_digest, expected_empty, 32));
  }`);

  /* EIP-712 Permit2 (name + chainId + verifyingContract) */
  const p2Domain = {name: 'Permit2', chainId: 11155111, verifyingContract: '0x000000000022D473030F116dDEE9F6B43aC78BA3'};
  const p2Types = {
    PermitDetails: [{name: 'token', type: 'address'}, {name: 'amount', type: 'uint160'}, {name: 'expiration', type: 'uint48'}, {name: 'nonce', type: 'uint48'}],
    PermitSingle: [{name: 'details', type: 'PermitDetails'}, {name: 'spender', type: 'address'}, {name: 'sigDeadline', type: 'uint256'}]
  };
  const p2Msg = {details: {token: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', amount: '1000000', expiration: '1800003600', nonce: '0'}, spender: '0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E', sigDeadline: '1800000600'};
  const p2Sep = TypedDataEncoder.hashDomain(p2Domain);
  const p2Struct = TypedDataEncoder.hashStruct('PermitSingle', p2Types, p2Msg);
  const p2Digest = TypedDataEncoder.hash(p2Domain, p2Types, p2Msg);
  const p2Sig = await signer.signTypedData(p2Domain, p2Types, p2Msg);
  const p2Parsed = Signature.from(p2Sig);
  assert.equal(verifyTypedData(p2Domain, p2Types, p2Msg, p2Sig), signer.address);
  parts.push(`{
    evm_eip712_domain_t d = {
      .flags = EVM_EIP712_DOMAIN_NAME | EVM_EIP712_DOMAIN_CHAIN_ID | EVM_EIP712_DOMAIN_VERIFYING,
      .name = "Permit2",
      .chain_id = 11155111,
      .verifying_contract = ${bytes(p2Domain.verifyingContract)}
    };
    uint8_t sep[32], exp_sep[] = ${bytes(p2Sep)};
    uint8_t sh[] = ${bytes(p2Struct)}, digest[32], exp_digest[] = ${bytes(p2Digest)};
    uint8_t sig_out[65], exp_sig[] = ${bytes(p2Sig)};
    assert(evm_eip712_domain_separator(&d, sep));
    assert(!memcmp(sep, exp_sep, 32));
    assert(evm_eip712_digest(sep, sh, digest));
    assert(!memcmp(digest, exp_digest, 32));
    struct sig sig = {${p2Parsed.yParity}, ${bytes(p2Parsed.r)}, ${bytes(p2Parsed.s)}};
    evm1559_crypto_backend_t backend = {&sig, sign_fixture};
    assert(evm1559_sign_digest_eth(digest, &backend, sig_out) == EVM1559_OK);
    assert(!memcmp(sig_out, exp_sig, 65));
  }`);

  /* EIP-712 5-field domain (name + version + chainId + verifyingContract + salt) */
  const salt = '0x' + '5a'.repeat(32);
  const d5 = {name: 'Polymarket CTF Exchange', version: '1', chainId: 137, verifyingContract: '0x4bFb41d5B3570DeFd03C39a9A4D8dE6Bd8B8982E', salt};
  const d5Sep = TypedDataEncoder.hashDomain(d5);
  parts.push(`{
    evm_eip712_domain_t d = {
      .flags = EVM_EIP712_DOMAIN_NAME | EVM_EIP712_DOMAIN_VERSION | EVM_EIP712_DOMAIN_CHAIN_ID | EVM_EIP712_DOMAIN_VERIFYING | EVM_EIP712_DOMAIN_SALT,
      .name = "Polymarket CTF Exchange",
      .version = "1",
      .chain_id = 137,
      .verifying_contract = ${bytes(d5.verifyingContract)},
      .salt = ${bytes(salt)}
    };
    uint8_t sep[32], exp_sep[] = ${bytes(d5Sep)};
    assert(evm_eip712_domain_separator(&d, sep));
    assert(!memcmp(sep, exp_sep, 32));
  }`);
}
parts.push('return 0;}');
const dir=mkdtempSync(join(tmpdir(),'agent-signer-interop-'));
try {
  const source=join(dir,'interop.c'), binary=join(dir,'interop');
  writeFileSync(source,parts.join('\n'));
  const isWin = process.platform === 'win32';
  const wslPath = p => '/mnt/' + p[0].toLowerCase() + p.slice(2).replace(/\\/g, '/');
  if (isWin) {
    execFileSync('wsl.exe', ['-d', 'Ubuntu', '--', 'bash', '-lc',
      'cd ' + wslPath(process.cwd()) + ' && gcc -std=c11 -Wall -Wextra -Werror -Icomponents/agent_policy/include -Ifirmware/components/signer ' +
      wslPath(source) + ' components/agent_policy/agent_policy.c firmware/components/signer/evm1559.c -o /tmp/agent-signer-interop && /tmp/agent-signer-interop'
    ], {stdio: 'inherit'});
  } else {
    execFileSync('cc',['-std=c11','-Wall','-Werror','-Icomponents/agent_policy/include','-Ifirmware/components/signer',
    source,'components/agent_policy/agent_policy.c','firmware/components/signer/evm1559.c','-o',binary],{stdio:'inherit'});
  execFileSync(binary,[],{stdio:'inherit'});
  }
  console.log(fixtures.length+' firmware/ethers transaction, EIP-191, and EIP-712 encodings agree');
} finally { rmSync(dir,{recursive:true,force:true}); }
