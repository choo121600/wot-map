import { fetchKey, KeyserverError, verifyCertification, type Certification, type ParsedKey } from "./keyserver";

export type NodeStatus = "loading" | "ready" | "missing" | "error";

export type WotNode = {
  id: string;
  status: NodeStatus;
  depth: number;
  expanded: boolean;
  key?: ParsedKey;
  error?: string;
};

/** unverifiable: the signer's key is not on the keyserver, so the signature cannot be checked */
export type EdgeStatus = "pending" | "valid" | "invalid" | "unverifiable";

export type WotEdge = {
  id: string;
  source: string;
  target: string;
  cert: Certification;
  status: EdgeStatus;
};

export type WotSnapshot = {
  rootId: string | null;
  nodes: WotNode[];
  edges: WotEdge[];
  /** Certifications that failed cryptographic verification – shown as a count, never drawn */
  invalid: number;
  busy: boolean;
};

const CONCURRENCY = 4;
/** The searched key is downloaded this many times and merged, since the keyserver pool is not always in sync */
const ROOT_COPIES = 3;
const EMPTY: WotSnapshot = { rootId: null, nodes: [], edges: [], invalid: 0, busy: false };

/**
 * Holds the explored part of the web of trust. Nodes enter the graph when a key they certified is expanded;
 * every loaded key contributes its incoming certifications, so edges among visible keys appear on their own.
 */
export class WotStore {
  private nodes = new Map<string, WotNode>();
  private verdicts = new Map<string, EdgeStatus>();
  private queue: string[] = [];
  private running = 0;
  private generation = 0;
  private rootId: string | null = null;
  private snapshot: WotSnapshot = EMPTY;
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = () => this.snapshot;

  /** Starts a new map at the given key and expands its direct signers. */
  start(keyId: string) {
    this.generation++;
    this.nodes = new Map();
    this.verdicts = new Map();
    this.queue = [];
    this.rootId = keyId;
    this.nodes.set(keyId, { id: keyId, status: "loading", depth: 0, expanded: true });
    this.enqueue(keyId);
  }

  reset() {
    this.generation++;
    this.nodes = new Map();
    this.verdicts = new Map();
    this.queue = [];
    this.rootId = null;
    this.emit();
  }

  /** Adds the signers of a loaded key to the map. */
  expand(id: string) {
    const node = this.nodes.get(id);
    if (!node || node.expanded) return;
    node.expanded = true;
    if (node.key) this.addSigners(node);
    this.emit();
  }

  private addSigners(node: WotNode) {
    for (const cert of node.key!.certifications) {
      if (cert.revoked || this.nodes.has(cert.signer)) continue;
      this.nodes.set(cert.signer, { id: cert.signer, status: "loading", depth: node.depth + 1, expanded: false });
      this.enqueue(cert.signer);
    }
  }

  private enqueue(id: string) {
    this.queue.push(id);
    this.pump();
    this.emit();
  }

  private pump() {
    while (this.running < CONCURRENCY && this.queue.length) {
      const id = this.queue.shift()!;
      this.running++;
      const generation = this.generation;
      void this.load(id, generation).finally(() => {
        this.running--;
        this.pump();
        this.emit();
      });
    }
  }

  private async load(id: string, generation: number) {
    let key: ParsedKey | undefined;
    let status: NodeStatus = "ready";
    let error: string | undefined;
    try {
      key = await fetchKey(id, id === this.rootId ? ROOT_COPIES : 1);
    } catch (e) {
      status = e instanceof KeyserverError && e.kind === "not-found" ? "missing" : "error";
      error = e instanceof Error ? e.message : String(e);
    }
    if (generation !== this.generation) return;
    const node = this.nodes.get(id);
    if (!node) return;
    node.status = status;
    node.key = key;
    node.error = error;
    if (key && node.expanded) this.addSigners(node);
    if (key) this.verifyAround(id, generation);
  }

  /** Verifies every drawable certification that touches this key and whose other end is loaded. */
  private verifyAround(id: string, generation: number) {
    for (const edge of this.collectEdges()) {
      if (edge.source !== id && edge.target !== id) continue;
      if (this.verdicts.has(edge.id)) continue;
      const signer = this.nodes.get(edge.source)?.key;
      if (!signer) continue;
      this.verdicts.set(edge.id, "pending");
      void verifyCertification(edge.cert, signer.key).then((ok) => {
        if (generation !== this.generation) return;
        this.verdicts.set(edge.id, ok ? "valid" : "invalid");
        this.emit();
      });
    }
  }

  private collectEdges(): WotEdge[] {
    const edges: WotEdge[] = [];
    for (const node of this.nodes.values()) {
      if (!node.key) continue;
      for (const cert of node.key.certifications) {
        if (cert.revoked) continue;
        const signer = this.nodes.get(cert.signer);
        if (!signer) continue;
        const id = `${cert.signer}>${node.id}`;
        const unreachable = signer.status === "missing" || signer.status === "error";
        const status = unreachable ? "unverifiable" : (this.verdicts.get(id) ?? "pending");
        edges.push({ id, source: cert.signer, target: node.id, cert, status });
      }
    }
    return edges;
  }

  private emit() {
    const all = this.collectEdges();
    this.snapshot = {
      rootId: this.rootId,
      nodes: [...this.nodes.values()].map((n) => ({ ...n })),
      edges: all.filter((e) => e.status !== "invalid"),
      invalid: all.filter((e) => e.status === "invalid").length,
      busy: this.running > 0 || this.queue.length > 0,
    };
    for (const listener of this.listeners) listener();
  }
}
