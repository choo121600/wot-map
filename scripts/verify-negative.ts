// A certification must stop verifying once its signed bytes are altered: npx tsx scripts/verify-negative.ts
// openpgp.js caches a successful verification on the packet, so every case starts from a fresh download.
import { fetchKey, verifyCertification } from "../lib/keyserver";

const ROOT = "BE7A512CBC72067A";
const SIGNER = "C32A4D0858F5A6EA";

async function freshCert() {
  const root = await fetchKey(ROOT);
  const cert = root.certifications.find((c) => c.signer === SIGNER);
  if (!cert) throw new Error(`expected certification by ${SIGNER} on ${ROOT}`);
  return { root, cert };
}

async function main() {
  const signer = await fetchKey(SIGNER);

  const genuine = await verifyCertification((await freshCert()).cert, signer.key, {});

  const { cert: forgedCert } = await freshCert();
  for (const entry of forgedCert.entries) {
    const tampered = entry.packet.signatureData!.slice();
    tampered[tampered.length - 1] ^= 0xff;
    entry.packet.signatureData = tampered;
  }
  const forged = await verifyCertification(forgedCert, signer.key, {});

  const { root, cert } = await freshCert();
  const wrongSigner = await verifyCertification(cert, root.key, {});

  // A certification left only on a user ID the owner retired no longer vouches for the key
  const { cert: retiredCert } = await freshCert();
  const retiredUids = Object.fromEntries(retiredCert.uids.map((u) => [u, { created: null, reason: "uid-invalid" as const, comment: null }]));
  const retired = await verifyCertification(retiredCert, signer.key, retiredUids);

  console.log({ genuine, forged, wrongSigner, retired });
  if (genuine !== "valid" || forged !== "invalid" || wrongSigner !== "invalid" || retired !== "retired-uid") process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
