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
  const by = (st: string) => s.edges.filter((e) => e.status === st).length;
  console.log(`edges valid=${by("valid")} unverifiable=${by("unverifiable")} invalid(hidden)=${s.invalid}`);
  for (const n of s.nodes) console.log(`  ${n.id} ${n.status} ${n.key?.uids[0] ?? n.error ?? ""}`);
  // invalid edges are hidden from the snapshot; recompute them so the smoke test can print which ones failed
  const shown = new Set(s.edges.map((e) => e.id));
  for (const n of s.nodes) {
    for (const c of n.key?.certifications ?? []) {
      const id = `${c.signer}>${n.id}`;
      if (!c.revoked && s.nodes.some((m) => m.id === c.signer) && !shown.has(id)) console.log(`  invalid ${id}`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
