export type ParsedUid = { name: string; email: string | null; comment: string | null };

/** Splits "Name (comment) <email>" into its parts; anything unparseable becomes the name. */
export function parseUid(uid: string): ParsedUid {
  const match = /^(.*?)\s*(?:\((.*)\))?\s*(?:<([^>]*)>)?$/.exec(uid.trim());
  const name = match?.[1]?.trim() || "";
  const comment = match?.[2]?.trim() || null;
  const email = match?.[3]?.trim() || null;
  return { name: name || email || uid, email, comment };
}

/** Groups of four hex digits, split into two halves as gpg prints them, so it can be compared line by line. */
export function formatFingerprint(fpr: string): [string, string] {
  const groups = fpr.match(/.{1,4}/g) ?? [fpr];
  const half = Math.ceil(groups.length / 2);
  return [groups.slice(0, half).join(" "), groups.slice(half).join(" ")];
}

const DATE = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "UTC" });

export function formatDate(date: Date | null | undefined): string {
  return date ? DATE.format(date) : "unknown";
}

/** What the signer claimed about how carefully they checked the identity (sig class 0x10–0x13). */
export function describeLevel(level: number): string {
  switch (level) {
    case 1:
      return "did not check identity";
    case 2:
      return "casual check";
    case 3:
      return "careful check";
    default:
      return "no claim";
  }
}
