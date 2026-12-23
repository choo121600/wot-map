"use client";

import { Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties, type FormEvent } from "react";
import { KeyPanel } from "@/components/key-panel";
import { WotGraph } from "@/components/wot-graph";
import { Button } from "@/components/ui/button-clean";
import { ShimmerText } from "@/components/ui/shimmer-loader";
import { formatDate, parseUid } from "@/lib/format";
import { KeyserverError, parseQuery, searchKeys, type Candidate } from "@/lib/keyserver";
import { EMPTY_SNAPSHOT, WotStore } from "@/lib/wot";

const EXAMPLES = ["choo121600@ubuntu.com"];

type Phase =
  | { kind: "idle" }
  | { kind: "searching" }
  | { kind: "choose"; candidates: Candidate[] }
  | { kind: "error"; message: string }
  | { kind: "map" };

function readQueryFromUrl(): string {
  return new URLSearchParams(window.location.search).get("q") ?? "";
}

function SearchForm({
  value,
  onChange,
  onSubmit,
  busy,
  large,
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: (e: FormEvent) => void;
  busy: boolean;
  large?: boolean;
}) {
  return (
    <form role="search" onSubmit={onSubmit} className="flex w-full items-center gap-2">
      <label className="relative flex-1">
        <span className="sr-only">Email, key ID or fingerprint</span>
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-neutral-400" aria-hidden />
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Email, key ID or fingerprint"
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          className={`w-full rounded-xl border border-neutral-200 bg-white pr-3 pl-9 text-neutral-900 shadow-[0_1px_2px_rgb(0_0_0/0.04)] outline-none placeholder:text-neutral-500 focus:border-neutral-400 focus:ring-4 focus:ring-neutral-900/5 ${large ? "h-11 text-base" : "h-9 text-sm"}`}
        />
      </label>
      {/* The button reads its height from --h; the hero field is 44px tall, so the button matches it */}
      <Button type="submit" size={large ? "lg" : "md"} loading={busy} style={large ? ({ "--h": "44px" } as CSSProperties) : undefined}>
        Map it
      </Button>
    </form>
  );
}

export function WotApp() {
  const store = useMemo(() => new WotStore(), []);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, () => EMPTY_SNAPSHOT);
  const [input, setInput] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const startMap = useCallback(
    (keyId: string) => {
      store.start(keyId);
      setSelectedId(keyId);
      setPhase({ kind: "map" });
    },
    [store],
  );

  const run = useCallback(
    async (raw: string) => {
      const query = parseQuery(raw);
      if (!query) {
        store.reset();
        setPhase({ kind: "idle" });
        return;
      }
      setPhase({ kind: "searching" });
      try {
        const candidates = await searchKeys(query);
        if (candidates.length === 1) startMap(candidates[0].keyId);
        else {
          store.reset();
          setPhase({ kind: "choose", candidates });
        }
      } catch (e) {
        store.reset();
        setPhase({ kind: "error", message: e instanceof KeyserverError ? e.message : "Something went wrong reading the keyserver answer." });
      }
    },
    [startMap, store],
  );

  const navigate = useCallback(
    (raw: string) => {
      const q = raw.trim();
      setInput(q);
      const url = q ? `?q=${encodeURIComponent(q)}` : window.location.pathname;
      window.history.pushState(null, "", url);
      void run(q);
    },
    [run],
  );

  useEffect(() => {
    const sync = () => {
      const q = readQueryFromUrl();
      setInput(q);
      void run(q);
    };
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, [run]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    navigate(input);
  };

  const selected = snapshot.nodes.find((n) => n.id === selectedId) ?? null;
  const searching = phase.kind === "searching";

  if (phase.kind !== "map") {
    return (
      <main className="flex flex-1 flex-col items-center justify-center px-5 py-16">
        <div className="w-full max-w-xl">
          <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-5xl">Who vouches for this key?</h1>
          <p className="mt-4 max-w-[60ch] text-base leading-relaxed text-neutral-600">
            Look up a PGP key on keyserver.ubuntu.com and see the people who certified it, and who certified them. Every
            signature is checked in your browser before it is drawn.
          </p>
          <div className="mt-8">
            <SearchForm value={input} onChange={setInput} onSubmit={submit} busy={searching} large />
          </div>

          {phase.kind === "idle" && (
            <p className="mt-4 text-sm text-neutral-500">
              Try{" "}
              {EXAMPLES.map((example, i) => (
                <span key={example}>
                  {i > 0 && " or "}
                  <button type="button" onClick={() => navigate(example)} className="font-medium text-neutral-800 underline underline-offset-4 hover:text-neutral-950">
                    {example}
                  </button>
                </span>
              ))}
            </p>
          )}

          {searching && (
            <p className="mt-4 text-sm text-neutral-600">
              <ShimmerText>Searching keyserver.ubuntu.com…</ShimmerText>
            </p>
          )}

          {phase.kind === "error" && (
            <p role="alert" className="mt-4 text-sm text-red-700">
              {phase.message}
            </p>
          )}

          {phase.kind === "choose" && (
            <div className="mt-6">
              <h2 className="text-sm font-semibold">{phase.candidates.length} keys match. Pick one to map.</h2>
              <ul className="mt-2 divide-y divide-neutral-200 rounded-xl border border-neutral-200 bg-white">
                {phase.candidates.map((c) => (
                  <li key={c.fingerprint}>
                    <button
                      type="button"
                      onClick={() => navigate(c.fingerprint)}
                      className="block w-full px-4 py-3 text-left hover:bg-neutral-50"
                    >
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="truncate font-medium">{parseUid(c.uids[0] ?? c.keyId).name}</span>
                        <span className="shrink-0 font-mono text-xs text-neutral-500">{c.keyId}</span>
                      </span>
                      <span className="mt-0.5 block truncate text-sm text-neutral-600">
                        {c.uids.map((u) => parseUid(u).email ?? u).join(", ")}
                      </span>
                      <span className="mt-0.5 block text-xs text-neutral-500">
                        Created {formatDate(c.created)}
                        {c.revoked && " · revoked"}
                        {c.expired && !c.revoked && " · expired"}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </main>
    );
  }

  const ready = snapshot.nodes.filter((n) => n.status === "ready").length;
  const loading = snapshot.nodes.filter((n) => n.status === "loading").length;
  const hiddenCount = (status: string) => snapshot.hidden.filter((e) => e.status === status).length;
  const hiddenParts = (
    [
      [hiddenCount("invalid"), "failed verification"],
      [hiddenCount("withdrawn"), "withdrawn by the signer"],
      [hiddenCount("signer-revoked"), "made by revoked keys"],
      [hiddenCount("retired-uid"), "only on retired user IDs"],
    ] as const
  ).filter(([n]) => n > 0);
  const hiddenSummary = hiddenParts.length
    ? `Not drawn: ${hiddenParts.map(([n, label]) => `${n} ${label}`).join(", ")}.`
    : null;

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-neutral-200 bg-white px-4 py-2.5">
        <button type="button" onClick={() => navigate("")} className="text-sm font-semibold tracking-tight">
          Web of Trust Map
        </button>
        <div className="min-w-[260px] flex-1 sm:max-w-md">
          <SearchForm value={input} onChange={setInput} onSubmit={submit} busy={false} />
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <section className="relative min-h-[55vh] flex-1 overflow-hidden bg-white lg:min-h-0" aria-label="Signature graph">
          <WotGraph snapshot={snapshot} selectedId={selectedId} onSelect={setSelectedId} />
          <div className="pointer-events-none absolute bottom-3 left-3 rounded-lg bg-white/90 px-3 py-2 text-xs text-neutral-600 shadow-[0_1px_3px_rgb(0_0_0/0.08)] tabular">
            <p>
              {ready} keys · {snapshot.edges.length} certifications
              {loading > 0 && <> · loading {loading}</>}
            </p>
            <p className="mt-0.5 hidden text-neutral-500 sm:block">Arrows point from signer to signed key. Hover a key to trace its signatures.</p>
            {hiddenSummary && (
              <p className="mt-0.5 text-amber-700">{hiddenSummary}</p>
            )}
          </div>
        </section>

        <aside className="w-full overflow-y-auto border-t border-neutral-200 bg-white lg:w-[380px] lg:border-t-0 lg:border-l" aria-label="Key details">
          {selected ? (
            <KeyPanel
              snapshot={snapshot}
              node={selected}
              onSelect={setSelectedId}
              onExpand={(id) => store.expand(id)}
              onRemap={(fpr) => navigate(fpr)}
            />
          ) : (
            <p className="p-5 text-sm text-neutral-600">Select a key on the map to see who certified it.</p>
          )}
        </aside>
      </div>
    </div>
  );
}
