// Lists every signature packet on each user ID of a key, as openpgp.js parses it: npx tsx scripts/certs.ts <keyid>
import { config, readKeys } from "openpgp";

async function main() {
  const id = process.argv[2];
  const res = await fetch(`https://keyserver.ubuntu.com/pks/lookup?op=get&options=mr&search=0x${id}`);
  const keys = await readKeys({
    armoredKeys: await res.text(),
    config: { ...config, ignoreMalformedPackets: true, ignoreUnsupportedPackets: true },
  });
  for (const user of keys[0].users) {
    console.log(user.userID?.userID);
    for (const s of user.otherCertifications) console.log(`  other ${s.issuerKeyID.toHex()} type=${s.signatureType}`);
    for (const s of user.selfCertifications) console.log(`  self  ${s.issuerKeyID.toHex()} type=${s.signatureType}`);
  }
}

main();
