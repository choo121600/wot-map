// Exercises the keyserver client and WotStore against the live keyserver: npx tsx scripts/smoke.ts <query>
import { parseQuery, searchKeys } from "../lib/keyserver";
import { WotStore } from "../lib/wot";

async function main() {
  const query = parseQuery(process.argv[2] ?? "choo121600@ubuntu.com");
  if (!query) throw new Error("empty query");
  const candidates = await searchKeys(query);
  console.log(`candidates: ${candidates.map((c) => `${c.keyId} ${c.uids[0]}`).join(" | ")}`);

  const store = new WotStore();
  store.start(candidates[0].keyId);
  await new Promise<void>((resolve) => {
    const unsubscribe = store.subscribe(() => {
      const s = store.getSnapshot();
      if (!s.busy && s.edges.every((e) => e.status !== "pending")) {
        unsubscribe();
        resolve();
      }
    });
  });
  const s = store.getSnapshot();
  const count = (st: string) => s.nodes.filter((n) => n.status === st).length;
  console.log(`nodes ready=${count("ready")} missing=${count("missing")} error=${count("error")}`);
  const by = (st: string) => [...s.edges, ...s.hidden].filter((e) => e.status === st).length;
  console.log(
    `edges valid=${by("valid")} unverifiable=${by("unverifiable")} | hidden invalid=${by("invalid")} withdrawn=${by("withdrawn")} signer-revoked=${by("signer-revoked")} retired-uid=${by("retired-uid")}`,
  );
  for (const n of s.nodes) {
    const k = n.key;
    const flags = [k?.revocation && `REVOKED(${k.revocation.reason})`, ...Object.keys(k?.uidRevocations ?? {}).map((u) => `retired uid ${u}`)];
    console.log(`  ${n.id} ${n.status} ${k?.uids[0] ?? n.error ?? ""} ${flags.filter(Boolean).join(" ")}`);
  }
  for (const e of s.hidden) console.log(`  hidden ${e.id} ${e.status}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
