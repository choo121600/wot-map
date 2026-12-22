import { config as defaultConfig, enums, readKeys, type Config, type PublicKey, type SignaturePacket, type User } from "openpgp";

export const KEYSERVER = "https://keyserver.ubuntu.com";

/** Keyservers carry decades-old keys, so parsing has to accept what openpgp.js would refuse for new messages. */
const PARSE_CONFIG: Config = {
  ...defaultConfig,
  ignoreUnsupportedPackets: true,
  ignoreMalformedPackets: true,
  minRSABits: 1024,
  rejectPublicKeyAlgorithms: new Set(),
  rejectHashAlgorithms: new Set(),
  rejectCurves: new Set(),
};

const CERTIFICATION_TYPES = new Set<number>([
  enums.signature.certGeneric,
  enums.signature.certPersona,
  enums.signature.certCasual,
  enums.signature.certPositive,
]);

export type QueryKind = "email" | "keyid" | "text";

export type Query = { kind: QueryKind; value: string };

export type Candidate = {
  fingerprint: string;
  keyId: string;
  created: Date | null;
  revoked: boolean;
  expired: boolean;
  uids: string[];
};

export type Certification = {
  signer: string;
  uids: string[];
  created: Date | null;
  level: number;
  revoked: boolean;
  packet: SignaturePacket;
  user: User;
};

export type ParsedKey = {
  keyId: string;
  fingerprint: string;
  uids: string[];
  created: Date;
  revoked: boolean;
  expires: Date | null;
  algorithm: string;
  certifications: Certification[];
  key: PublicKey;
};

export class KeyserverError extends Error {
  constructor(
    message: string,
    readonly kind: "not-found" | "network" | "unreadable",
  ) {
    super(message);
  }
}

const HEX = /^(0x)?([0-9a-f]{8}|[0-9a-f]{16}|[0-9a-f]{40}|[0-9a-f]{64})$/i;

export function parseQuery(raw: string): Query | null {
  const value = raw.trim();
  if (!value) return null;
  const compact = value.replace(/\s+/g, "");
  const hex = HEX.exec(compact);
  if (hex) return { kind: "keyid", value: hex[2].toUpperCase() };
  if (/^[^\s@]+@[^\s@]+$/.test(value)) return { kind: "email", value: value.toLowerCase() };
  return { kind: "text", value };
}

async function lookup(params: Record<string, string>): Promise<Response> {
  const url = `${KEYSERVER}/pks/lookup?${new URLSearchParams({ options: "mr", ...params })}`;
  let res: Response;
  try {
    res = await fetch(url);
  } catch {
    // keyserver.ubuntu.com sends its 404 without CORS headers, so a miss looks like a network failure in a
    // browser. An opaque no-cors request still succeeds when the server answered, which tells the two apart.
    const answered = await fetch(url, { mode: "no-cors" }).then(
      () => true,
      () => false,
    );
    if (answered) throw new KeyserverError("No key on keyserver.ubuntu.com matches this search.", "not-found");
    throw new KeyserverError("Could not reach keyserver.ubuntu.com. Check your connection and try again.", "network");
  }
  if (res.status === 404) throw new KeyserverError("No key on keyserver.ubuntu.com matches this search.", "not-found");
  if (!res.ok) throw new KeyserverError(`keyserver.ubuntu.com answered ${res.status}. Try again in a moment.`, "network");
  return res;
}

async function readArmored(armored: string): Promise<PublicKey[]> {
  try {
    return (await readKeys({ armoredKeys: armored, config: PARSE_CONFIG })) as PublicKey[];
  } catch {
    throw new KeyserverError("The keyserver returned a key this page cannot read.", "unreadable");
  }
}

/**
 * Finds keys for an email, key ID or name. Uses op=get rather than the machine-readable index because only
 * op=get sends CORS headers on keyserver.ubuntu.com, so the index cannot be read from a browser.
 */
export async function searchKeys(query: Query): Promise<Candidate[]> {
  const search = query.kind === "keyid" ? `0x${query.value}` : query.value;
  const keys = await readArmored(await (await lookup({ op: "get", search })).text());
  const now = new Date();
  const candidates = await Promise.all(
    keys.map(async (key): Promise<Candidate> => {
      const expiration = await key.getExpirationTime(undefined, PARSE_CONFIG).catch(() => null);
      const fingerprint = key.getFingerprint().toUpperCase();
      return {
        fingerprint,
        keyId: fingerprint.slice(-16),
        created: key.getCreationTime(),
        revoked: key.revocationSignatures.length > 0,
        expired: expiration instanceof Date && expiration < now,
        uids: key.users.flatMap((u) => (u.userID ? [u.userID.userID] : [])),
      };
    }),
  );
  if (!candidates.length) throw new KeyserverError("No key on keyserver.ubuntu.com matches this search.", "not-found");
  return candidates;
}

const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();

function issuerOf(sig: SignaturePacket): string {
  if (sig.issuerFingerprint) return toHex(sig.issuerFingerprint).slice(-16);
  return sig.issuerKeyID.toHex().toUpperCase();
}

function uidLabel(user: User): string {
  if (user.userID) return user.userID.userID;
  return "[photo]";
}

async function downloadKey(id: string): Promise<PublicKey> {
  const keys = await readArmored(await (await lookup({ op: "get", search: `0x${id}` })).text());
  const wanted = id.toUpperCase();
  const key = keys.find((k) => k.getFingerprint().toUpperCase().endsWith(wanted)) ?? keys[0];
  if (!key) throw new KeyserverError("No key on keyserver.ubuntu.com matches this search.", "not-found");
  return key;
}

/**
 * Fetches a key by 16-hex key ID or fingerprint and extracts the third-party certifications on its user IDs.
 * keyserver.ubuntu.com is a pool whose servers are not always in sync, so `copies` > 1 downloads the key
 * several times and merges the signatures every copy carries.
 */
export async function fetchKey(id: string, copies = 1): Promise<ParsedKey> {
  const results = await Promise.allSettled(Array.from({ length: copies }, () => downloadKey(id)));
  const downloaded = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  if (!downloaded.length) throw (results[0] as PromiseRejectedResult).reason;
  let key = downloaded[0];
  for (const other of downloaded.slice(1)) {
    key = await key.update(other, undefined, PARSE_CONFIG).catch(() => key);
  }

  const keyId = key.getKeyID().toHex().toUpperCase();
  const bySigner = new Map<string, Certification>();
  for (const user of key.users) {
    const revokedBy = new Set(user.revocationSignatures.map(issuerOf));
    for (const sig of user.otherCertifications) {
      if (sig.signatureType === null || !CERTIFICATION_TYPES.has(sig.signatureType)) continue;
      const signer = issuerOf(sig);
      if (signer === keyId) continue;
      const existing = bySigner.get(signer);
      if (existing) {
        existing.uids.push(uidLabel(user));
        if (sig.created && (!existing.created || sig.created > existing.created)) existing.created = sig.created;
        continue;
      }
      bySigner.set(signer, {
        signer,
        uids: [uidLabel(user)],
        created: sig.created,
        level: sig.signatureType - enums.signature.certGeneric,
        revoked: revokedBy.has(signer),
        packet: sig,
        user,
      });
    }
  }

  const expiration = await key.getExpirationTime(undefined, PARSE_CONFIG).catch(() => null);
  return {
    keyId,
    fingerprint: key.getFingerprint().toUpperCase(),
    uids: key.users.filter((u) => u.userID).map((u) => u.userID!.userID),
    created: key.getCreationTime(),
    revoked: key.revocationSignatures.length > 0,
    expires: expiration instanceof Date ? expiration : null,
    algorithm: describeAlgorithm(key),
    certifications: [...bySigner.values()],
    key,
  };
}

function describeAlgorithm(key: PublicKey): string {
  const info = key.getAlgorithmInfo();
  if ("bits" in info && info.bits) return `${info.algorithm.startsWith("rsa") ? "RSA" : info.algorithm.toUpperCase()} ${info.bits}`;
  if ("curve" in info && info.curve) return String(info.curve).replace(/Legacy$/, "").replace(/^ed/, "Ed").replace(/^curve/, "Curve");
  return String(info.algorithm);
}

/**
 * Cryptographically checks a certification against the signer's key. Keyservers do not, so forged ones exist.
 * User.verifyCertificate is not used: it demands a signing-capable key, while certifications are usually made
 * by certify-only primary keys.
 */
export async function verifyCertification(cert: Certification, signer: PublicKey): Promise<boolean> {
  const issuing = signer.getKeys(cert.packet.issuerKeyID)[0];
  if (!issuing || cert.packet.signatureType === null) return false;
  const data = { userID: cert.user.userID, userAttribute: cert.user.userAttribute, key: cert.user.mainKey.keyPacket };
  try {
    await cert.packet.verify(issuing.keyPacket, cert.packet.signatureType, data, cert.packet.created ?? undefined, false, PARSE_CONFIG);
    return true;
  } catch {
    return false;
  }
}

export function keyserverUrl(fingerprint: string): string {
  return `${KEYSERVER}/pks/lookup?op=vindex&fingerprint=on&search=0x${fingerprint}`;
}
