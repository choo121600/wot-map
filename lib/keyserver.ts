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

export type RevocationReason = "compromised" | "superseded" | "retired" | "uid-invalid" | "unspecified";

export type Revocation = {
  created: Date | null;
  reason: RevocationReason;
  /** Free text the owner gave with the revocation */
  comment: string | null;
};

/** One signer's certification of one user ID, with any later revocation the signer issued for it */
export type CertEntry = {
  uid: string;
  user: User;
  packet: SignaturePacket;
  /** Revocations by the same signer on this user ID, newer than the certification; checked on verify */
  withdrawals: SignaturePacket[];
};

/** Everything one signer certified on this key, across its user IDs */
export type Certification = {
  signer: string;
  uids: string[];
  created: Date | null;
  level: number;
  entries: CertEntry[];
};

/** Result of checking a signer's certifications against the signer's key */
export type CertVerdict = "valid" | "invalid" | "withdrawn" | "retired-uid";

export type ParsedKey = {
  keyId: string;
  fingerprint: string;
  /** User IDs the owner still uses come first, so uids[0] is a live identity whenever one exists */
  uids: string[];
  /** User IDs the owner revoked ("no longer used"), by user ID string */
  uidRevocations: Record<string, Revocation>;
  created: Date;
  /** Verified revocation of the whole key by its owner */
  revocation: Revocation | null;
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
        revoked: (await verifiedKeyRevocation(key, fingerprint.slice(-16))) !== null,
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
  const keyRevocation = await verifiedKeyRevocation(key, keyId);

  const uidRevocations: Record<string, Revocation> = {};
  const bySigner = new Map<string, Certification>();
  for (const user of key.users) {
    const label = uidLabel(user);
    const uidRevocation = await verifiedUidRevocation(key, user, keyId);
    if (uidRevocation && user.userID) uidRevocations[label] = uidRevocation;
    for (const sig of user.otherCertifications) {
      if (sig.signatureType === null || !CERTIFICATION_TYPES.has(sig.signatureType)) continue;
      const signer = issuerOf(sig);
      if (signer === keyId) continue;
      const withdrawals = user.revocationSignatures.filter(
        (r) => issuerOf(r) === signer && (!sig.created || !r.created || r.created >= sig.created),
      );
      const entry: CertEntry = { uid: label, user, packet: sig, withdrawals };
      const existing = bySigner.get(signer);
      if (existing) {
        existing.entries.push(entry);
        if (!existing.uids.includes(label)) existing.uids.push(label);
        if (sig.created && (!existing.created || sig.created > existing.created)) existing.created = sig.created;
        continue;
      }
      bySigner.set(signer, {
        signer,
        uids: [label],
        created: sig.created,
        level: sig.signatureType - enums.signature.certGeneric,
        entries: [entry],
      });
    }
  }

  const uids = key.users.flatMap((u) => (u.userID ? [u.userID.userID] : []));
  uids.sort((a, b) => Number(a in uidRevocations) - Number(b in uidRevocations));
  const expiration = await key.getExpirationTime(undefined, PARSE_CONFIG).catch(() => null);
  return {
    keyId,
    fingerprint: key.getFingerprint().toUpperCase(),
    uids,
    uidRevocations,
    created: key.getCreationTime(),
    revocation: keyRevocation,
    expires: expiration instanceof Date ? expiration : null,
    algorithm: describeAlgorithm(key),
    certifications: [...bySigner.values()],
    key,
  };
}

function revocationOf(sig: SignaturePacket): Revocation {
  const flag = sig.reasonForRevocationFlag;
  const reason: RevocationReason =
    flag === enums.reasonForRevocation.keyCompromised
      ? "compromised"
      : flag === enums.reasonForRevocation.keySuperseded
        ? "superseded"
        : flag === enums.reasonForRevocation.keyRetired
          ? "retired"
          : flag === enums.reasonForRevocation.userIDInvalid
            ? "uid-invalid"
            : "unspecified";
  return { created: sig.created, reason, comment: sig.reasonForRevocationString?.trim() || null };
}

async function verifies(sig: SignaturePacket, signing: PublicKey, type: enums.signature, data: object): Promise<boolean> {
  const issuing = signing.getKeys(sig.issuerKeyID)[0];
  if (!issuing) return false;
  try {
    await sig.verify(issuing.keyPacket, type, data, sig.created ?? undefined, false, PARSE_CONFIG);
    return true;
  } catch {
    return false;
  }
}

/**
 * The key's own revocation, verified. Keyservers accept any packet, so an unverified one could be forged to
 * make a key look dead. Revocations by a designated third-party revoker are not considered.
 */
async function verifiedKeyRevocation(key: PublicKey, keyId: string): Promise<Revocation | null> {
  for (const sig of key.revocationSignatures) {
    if (issuerOf(sig) !== keyId) continue;
    if (await verifies(sig, key, enums.signature.keyRevocation, { key: key.keyPacket })) return revocationOf(sig);
  }
  return null;
}

/** The owner's revocation of a user ID, if it is verified and newer than the owner's latest self-signature */
async function verifiedUidRevocation(key: PublicKey, user: User, keyId: string): Promise<Revocation | null> {
  const latestSelf = Math.max(0, ...user.selfCertifications.map((s) => s.created?.getTime() ?? 0));
  const data = { userID: user.userID, userAttribute: user.userAttribute, key: key.keyPacket };
  for (const sig of user.revocationSignatures) {
    if (issuerOf(sig) !== keyId) continue;
    if ((sig.created?.getTime() ?? 0) < latestSelf) continue;
    if (await verifies(sig, key, enums.signature.certRevocation, data)) return revocationOf(sig);
  }
  return null;
}

function describeAlgorithm(key: PublicKey): string {
  const info = key.getAlgorithmInfo();
  if ("bits" in info && info.bits) return `${info.algorithm.startsWith("rsa") ? "RSA" : info.algorithm.toUpperCase()} ${info.bits}`;
  if ("curve" in info && info.curve) return String(info.curve).replace(/Legacy$/, "").replace(/^ed/, "Ed").replace(/^curve/, "Curve");
  return String(info.algorithm);
}

/**
 * Checks a signer's certifications against the signer's key. Keyservers do not, so forged ones exist.
 * User.verifyCertificate is not used: it demands a signing-capable key, while certifications are usually made
 * by certify-only primary keys.
 *
 * valid: at least one certification verifies, is not withdrawn, and is on a user ID the owner still uses.
 * withdrawn: the signer later revoked every certification that verified.
 * retired-uid: what remains is only on user IDs the owner revoked.
 */
export async function verifyCertification(
  cert: Certification,
  signer: PublicKey,
  uidRevocations: Record<string, Revocation>,
): Promise<CertVerdict> {
  let anyVerified = false;
  let anyStanding = false;
  for (const entry of cert.entries) {
    const data = { userID: entry.user.userID, userAttribute: entry.user.userAttribute, key: entry.user.mainKey.keyPacket };
    if (entry.packet.signatureType === null) continue;
    if (!(await verifies(entry.packet, signer, entry.packet.signatureType, data))) continue;
    anyVerified = true;
    let withdrawn = false;
    for (const w of entry.withdrawals) {
      if (await verifies(w, signer, enums.signature.certRevocation, data)) {
        withdrawn = true;
        break;
      }
    }
    if (withdrawn) continue;
    anyStanding = true;
    if (!(entry.uid in uidRevocations)) return "valid";
  }
  if (!anyVerified) return "invalid";
  return anyStanding ? "retired-uid" : "withdrawn";
}

export function keyserverUrl(fingerprint: string): string {
  return `${KEYSERVER}/pks/lookup?op=vindex&fingerprint=on&search=0x${fingerprint}`;
}
