"use client";

import { Check, CircleDashed, Copy, ExternalLink, GitFork, Network } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button-clean";
import { Skeleton } from "@/components/ui/shimmer-loader";
import { describeLevel, formatDate, formatFingerprint, parseUid } from "@/lib/format";
import { keyserverUrl } from "@/lib/keyserver";
import type { EdgeStatus, WotNode, WotSnapshot } from "@/lib/wot";

function StatusMark({ status }: { status: EdgeStatus | undefined }) {
  if (status === "valid")
    return (
      <span className="inline-flex items-center gap-1 text-xs text-emerald-700">
        <Check className="size-3.5" aria-hidden />
        verified
      </span>
    );
  if (status === "unverifiable")
    return (
      <span className="inline-flex items-center gap-1 text-xs text-neutral-500">
        <CircleDashed className="size-3.5" aria-hidden />
        signer key missing
      </span>
    );
  return <span className="text-xs text-neutral-500">checking…</span>;
}

function CopyFingerprint({ fingerprint }: { fingerprint: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="ghost"
      size="sm"
      icon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      onClick={async () => {
        await navigator.clipboard.writeText(fingerprint);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? "Copied" : "Copy"}
    </Button>
  );
}

export function KeyPanel({
  snapshot,
  node,
  onSelect,
  onExpand,
  onRemap,
}: {
  snapshot: WotSnapshot;
  node: WotNode;
  onSelect: (id: string) => void;
  onExpand: (id: string) => void;
  onRemap: (fingerprint: string) => void;
}) {
  const byId = new Map(snapshot.nodes.map((n) => [n.id, n]));
  const edgeStatus = new Map(snapshot.edges.map((e) => [e.id, e.status]));

  if (node.status === "loading") {
    return (
      <div className="space-y-3 p-5" aria-busy>
        <Skeleton width="60%" height={20} />
        <Skeleton width="80%" />
        <Skeleton width="100%" height={44} />
      </div>
    );
  }

  if (!node.key) {
    return (
      <div className="space-y-2 p-5">
        <h2 className="text-lg font-semibold tracking-tight">Key {node.id}</h2>
        <p className="text-sm text-neutral-600">
          {node.status === "missing"
            ? "This key signed someone on the map, but keyserver.ubuntu.com does not have it, so its name and signatures are unknown."
            : node.error}
        </p>
      </div>
    );
  }

  const key = node.key;
  const primary = parseUid(key.uids[0] ?? key.keyId);
  const certs = key.certifications.filter((c) => !c.revoked);
  const signedHere = snapshot.edges.filter((e) => e.source === node.id).map((e) => e.target);

  return (
    <div className="divide-y divide-neutral-200">
      <section className="space-y-3 p-5">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-balance">{primary.name}</h2>
          <ul className="mt-1 space-y-0.5 text-sm text-neutral-600">
            {key.uids.map((uid) => {
              const parsed = parseUid(uid);
              return <li key={uid} className="break-all">{parsed.email ?? uid}</li>;
            })}
          </ul>
        </div>

        <div>
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-neutral-500">Fingerprint</span>
            <CopyFingerprint fingerprint={key.fingerprint} />
          </div>
          <p className="font-mono text-[13px] leading-relaxed tabular">
            {formatFingerprint(key.fingerprint).map((line) => (
              <span key={line} className="block">
                {line}
              </span>
            ))}
          </p>
        </div>

        <dl className="grid grid-cols-[auto_auto_1fr] gap-x-6 gap-y-2 text-sm">
          <div>
            <dt className="text-xs text-neutral-500">Algorithm</dt>
            <dd>{key.algorithm}</dd>
          </div>
          <div>
            <dt className="text-xs text-neutral-500">Created</dt>
            <dd className="tabular">{formatDate(key.created)}</dd>
          </div>
          <div>
            <dt className="text-xs text-neutral-500">Status</dt>
            <dd className={key.revoked ? "text-red-700" : key.expires && key.expires < new Date() ? "text-amber-700" : ""}>
              {key.revoked ? "Revoked" : key.expires && key.expires < new Date() ? "Expired" : "Valid"}
            </dd>
          </div>
        </dl>

        <div className="flex flex-wrap gap-2">
          {!node.expanded && certs.length > 0 && (
            <Button size="sm" icon={<GitFork className="size-3.5" />} onClick={() => onExpand(node.id)}>
              Show its {certs.length} signers
            </Button>
          )}
          {node.id !== snapshot.rootId && (
            <Button size="sm" variant="secondary" icon={<Network className="size-3.5" />} onClick={() => onRemap(key.fingerprint)}>
              Map from this key
            </Button>
          )}
          <Button size="sm" variant="ghost" iconRight={<ExternalLink className="size-3.5" />} asChild>
            <a href={keyserverUrl(key.fingerprint)} target="_blank" rel="noreferrer">
              Keyserver
            </a>
          </Button>
        </div>
      </section>

      <section className="p-5">
        <h3 className="text-sm font-semibold">
          Certified by {certs.length} {certs.length === 1 ? "key" : "keys"}
        </h3>
        {certs.length === 0 ? (
          <p className="mt-2 text-sm text-neutral-600">Nobody has certified this key on keyserver.ubuntu.com yet.</p>
        ) : (
          <ul className="mt-2 -mx-2">
            {certs
              .slice()
              .sort((a, b) => (b.created?.getTime() ?? 0) - (a.created?.getTime() ?? 0))
              .map((cert) => {
                const signer = byId.get(cert.signer);
                const name = signer?.key ? parseUid(signer.key.uids[0] ?? cert.signer).name : null;
                const onMap = Boolean(signer);
                const status = edgeStatus.get(`${cert.signer}>${node.id}`);
                const body = (
                  <>
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="truncate font-medium">{name ?? cert.signer}</span>
                      <span className="shrink-0 text-xs text-neutral-500 tabular">{formatDate(cert.created)}</span>
                    </span>
                    <span className="flex items-center justify-between gap-2 text-xs text-neutral-500">
                      <span className="truncate">
                        {cert.signer.slice(-8)} · {describeLevel(cert.level)}
                      </span>
                      {onMap ? <StatusMark status={status} /> : <span>not on map</span>}
                    </span>
                  </>
                );
                return (
                  <li key={cert.signer}>
                    {onMap ? (
                      <button
                        type="button"
                        onClick={() => onSelect(cert.signer)}
                        className="block w-full rounded-lg px-2 py-1.5 text-left text-sm hover:bg-neutral-100"
                      >
                        {body}
                      </button>
                    ) : (
                      <div className="px-2 py-1.5 text-sm">{body}</div>
                    )}
                  </li>
                );
              })}
          </ul>
        )}
      </section>

      <section className="p-5">
        <h3 className="text-sm font-semibold">Signed on this map</h3>
        {signedHere.length === 0 ? (
          <p className="mt-2 text-sm text-neutral-600">None of the keys shown here carry a signature from this key.</p>
        ) : (
          <ul className="mt-2 -mx-2">
            {signedHere.map((id) => {
              const target = byId.get(id);
              const name = target?.key ? parseUid(target.key.uids[0] ?? id).name : id;
              return (
                <li key={id}>
                  <button
                    type="button"
                    onClick={() => onSelect(id)}
                    className="block w-full truncate rounded-lg px-2 py-1.5 text-left text-sm hover:bg-neutral-100"
                  >
                    {name} <span className="text-xs text-neutral-500">{id.slice(-8)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <p className="mt-3 text-xs leading-relaxed text-neutral-500">
          Keyservers only store signatures on the key that received them, so the keys this person signed show up only once
          those keys are on the map.
        </p>
      </section>
    </div>
  );
}
