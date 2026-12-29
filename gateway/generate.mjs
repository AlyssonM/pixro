import {createHash, randomBytes} from 'node:crypto';

export const chain = 'bafyriqhijw5soalbtppuwwjbskfiriqy6swa5qd5trgbzx4nypnu7mp7iyhx7m2iin2nxnglmngvjgirzb7bvlisxq3uygoik7ozbybxnftiw';
export async function curbyPulse(request = fetch) {
  let index = 'latest';
  for (let i=0; i<6; i++) {
    const response = await request('https://api.entwine.me/chains/' + chain + '/pulses/' + index, {
      headers:{accept:'application/json'}, redirect:'error', signal:AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error('CURBy unavailable');
    const content = (await response.json())?.data?.content;
    if (content?.chain?.['/'] !== chain || !Number.isSafeInteger(content.index) || content.index<1 ||
        (index !== 'latest' && content.index !== index)) throw new Error('Invalid CURBy chain or index');
    const pulse=content.payload;
    if (pulse?.stage === 'randomness') {
      const encoded=pulse.randomness?.['/']?.bytes;
      if (typeof encoded !== 'string' || !/^[A-Za-z0-9+/]{86}$/.test(encoded) ||
          !Number.isSafeInteger(pulse.round) || !Number.isFinite(Date.parse(pulse.timestamp)))
        throw new Error('Invalid CURBy output');
      const bytes=Buffer.from(encoded,'base64');
      if (bytes.toString('base64').slice(0,-2)!==encoded || !bytes.some(Boolean))
        throw new Error('Invalid CURBy bytes');
      return {index:content.index, date:new Date(pulse.timestamp).toISOString(),
        digest:createHash('sha256').update(bytes).digest('hex')};
    }
    index=content.index-1;
  }
  throw new Error('No usable CURBy pulse found');
}

export async function generateWallet(words, passphrase, pulse, device) {
  if (![12,24].includes(words)) throw new Error('Choose 12 or 24 words');
  const pc=randomBytes(32);
  try {
    const result=await device({op:'generate-wallet',words,passphrase,pc:pc.toString('hex'),curby:pulse.digest},630000);
    if (!/^0x[0-9a-fA-F]{40}$/.test(result.address)) throw new Error();
    return {address:result.address};
  } catch {
    throw new Error('Generation failed or cancelled. Check T-Display and vault status before retrying.');
  } finally { pc.fill(0); }
}
