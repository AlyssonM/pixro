# Licensing and attribution

## Software

Copyright Pixro contributors. Original Pixro software and accompanying software documentation are distributed under the [GNU General Public License, version 3 only](LICENSE) (SPDX `GPL-3.0-only`), without warranty. This covers Pixro firmware, shared device components, gateway, browser extension, web demo, tools and tests, subject to the exceptions below. The package is private on npm to prevent accidental registry publication.

Pixro continues the Agent Wallet Signer project. The predecessor's npm manifest identified ISC. The rights holder authorized this release under GPLv3. Earlier grants and third-party notices remain intact. The T-Display configuration and word entry workflow were informed by [Blockstream Jade](https://github.com/Blockstream/Jade) and [BIP39](https://github.com/bitcoin/bips/blob/master/bip-0039.mediawiki). Pixro is independent of Blockstream and LilyGO.

## Hardware

The original [Press 01 enclosure](hardware/case/README.md), including editable CAD source, generated geometry and fabrication instructions, is distributed under [CERN-OHL-S-2.0](LICENSES/CERN-OHL-S-2.0.txt). The external LilyGO module, vendor CAD and third-party enclosures are outside this grant. The cover is a concept illustration and is not manufacturing source. No earlier third-party case files are part of the public distribution.

## Other components and branding

- [libwally-core](firmware/components/libwally-core/upstream/LICENSE), [secp256k1](firmware/components/libwally-core/upstream/src/secp256k1/COPYING), [ctaes](firmware/components/libwally-core/upstream/src/ctaes/COPYING) and bundled CCAN components keep their own licenses and notices. See individual source directories.
- ESP-IDF, PlatformIO, compiler tools, npm and Python dependencies retain their licenses. Match dependency sources, notices and build instructions to the actual binary before distribution.
- The [Pixro brand policy](TRADEMARKS.md) addresses product identity. It does not modify the software or hardware licenses.

## Commercial distribution

The project permits commercial use under the applicable licenses. Anyone shipping covered devices must review the terms for that distribution, including corresponding software source, license notices, applicable GPLv3 section 6 installation information for User Products and complete enclosure source under CERN-OHL-S. Preserve build scripts and source for each shipped revision. Review the installation path before shipping a locked bootloader. No production hardware or safety certification is claimed.
