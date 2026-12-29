const assert = require('node:assert/strict');
const { HDNodeWallet } = require('ethers');
const mnemonic = 'abandon '.repeat(11) + 'about';
const path = "m/44'/60'/0'/0/0";
const vectors = [
 ['', '0x5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc19a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4', '0x9858effd232b4033e47d90003d41ec34ecaeda94'],
 ['TREZOR', '0xc55257c360c07c72029aebc1b53c05ed0362ada38ead3e3e9efa3708e53495531f09a6987599d18264c1e1c92f2cf141630c7a3c4ab7c81b2f001698e7463b04', '0x9c32f71d4db8fb9e1a58b0a80df79935e7256fa6'],
 ['\u00e9', '0xf37f8652bf7004d4bd4ba7702e70e647f54965758656423dde58d64fa725c1e8be1b0416864e10f714c0730e46f9676079b4fd4f72fcf0c09a120ae65589c091', '0xebe54cabedc37640a81af9fb7b1175a43f64cd10'],
 ['e\u0301', '0xf37f8652bf7004d4bd4ba7702e70e647f54965758656423dde58d64fa725c1e8be1b0416864e10f714c0730e46f9676079b4fd4f72fcf0c09a120ae65589c091', '0xebe54cabedc37640a81af9fb7b1175a43f64cd10']
];
for (const [pass, seed, address] of vectors) {
 const wallet = HDNodeWallet.fromPhrase(mnemonic, pass, path);
 assert.equal(wallet.mnemonic.computeSeed(), seed);
 assert.equal(wallet.address.toLowerCase(), address);
}
console.log('Ethers public BIP39 interoperability vectors passed.');
