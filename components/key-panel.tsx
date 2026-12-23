"use client";

import { Ban, Check, CircleDashed, Copy, ExternalLink, GitFork, Network, Undo2, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button-clean";
import { Skeleton } from "@/components/ui/shimmer-loader";
import { describeLevel, formatDate, formatFingerprint, parseUid } from "@/lib/format";
import { keyserverUrl, type Revocation } from "@/lib/keyserver";
import { DRAWN, type EdgeStatus, type WotNode, type WotSnapshot } from "@/lib/wot";

const REASONS: Record<Revocation["reason"], string> = {
  compromised: "key compromised",
  superseded: "replaced by a new key",
  retired: "no longer used",
  "uid-invalid": "no longer used",
  unspecified: "no reason given",
};

export function describeRevocation(r: Revocation): string {
  return `${REASONS[r.reason]} · ${formatDate(r.created)}${r.comment ? ` · “${r.comment}”` : ""}`;
}

function StatusMark({ status }: { status: EdgeStatus | undefined }) {
  const mark = (icon: React.ReactNode, label: string, tone: string) => (
    <span className={`inline-flex shrink-0 items-center gap-1 text-xs ${tone}`}>
      {icon}
      {label}
    </span>
  );
  switch (status) {
    case "valid":
      return mark(<Check className="size-3.5" aria-hidden />, "verified", "text-emerald-700");
    case "unverifiable":
      return mark(<CircleDashed className="size-3.5" aria-hidden />, "signer key missing", "text-neutral-500");
    case "withdrawn":
      return mark(<Undo2 className="size-3.5" aria-hidden />, "withdrawn by signer", "text-amber-700");
    case "retired-uid":
      return mark(<Ban className="size-3.5" aria-hidden />, "only on retired user IDs", "text-neutral-500");
    case "signer-revoked":
      return mark(<Ban className="size-3.5" aria-hidden />, "signer key revoked", "text-red-700");
    case "invalid":
      return mark(<X className="size-3.5" aria-hidden />, "failed verification", "text-red-700");
    default:
      return <span className="shrink-0 text-xs text-neutral-500">checking…</span>;
  }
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
  const edgeStatus = new Map([...snapshot.edges, ...snapshot.hidden].map((e) => [e.id, e.status]));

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
  const certs = key.certifications;
  const expired = !key.revocation && key.expires !== null && key.expires < new Date();
  const signedHere = snapshot.edges.filter((e) => e.source === node.id).map((e) => e.target);

  return (
    <div className="divide-y divide-neutral-200">
      <section className="space-y-3 p-5">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-balance">{primary.name}</h2>
          <ul className="mt-1 space-y-0.5 text-sm text-neutral-600">
            {key.uids.map((uid) => {
              const parsed = parseUid(uid);
              const retired = key.uidRevocations[uid];
              return (
                <li key={uid} className="break-all">
                  <span className={retired ? "text-neutral-400 line-through" : undefined}>{parsed.email ?? uid}</span>
                  {retired && <span className="block text-xs text-neutral-500">{describeRevocation(retired)}</span>}
                </li>
              );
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
            <dd className={key.revocation ? "text-red-700" : expired ? "text-amber-700" : ""}>
              {key.revocation ? "Revoked" : expired ? "Expired" : "Valid"}
            </dd>
          </div>
        </dl>

        {key.revocation && (
          <p role="note" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
            The owner revoked this key: {describeRevocation(key.revocation)}.
            {key.revocation.reason === "superseded" || key.revocation.reason === "retired"
              ? " Signatures it made before then still count."
              : " Nothing it signed counts any more."}
          </p>
        )}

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
        <p className="mt-0.5 text-xs text-neutral-500">
          Struck-through signatures no longer vouch for this key and are left off the map.
        </p>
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
                const standing = status === undefined || DRAWN.has(status);
                const body = (
                  <>
                    <span className="flex items-baseline justify-between gap-2">
                      <span className={`truncate font-medium ${standing ? "" : "text-neutral-400 line-through"}`}>{name ?? cert.signer}</span>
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
