"use client";

import { forceX, forceY } from "d3-force-3d";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ForceGraphMethods, LinkObject, NodeObject } from "react-force-graph-2d";
import { ShimmerText } from "@/components/ui/shimmer-loader";
import { parseUid } from "@/lib/format";
import type { WotEdge, WotNode, WotSnapshot } from "@/lib/wot";

// next/dynamic drops the component's generics, so the original signature is restored
const ForceGraph2D = dynamic(() => import("react-force-graph-2d"), { ssr: false }) as unknown as typeof import("react-force-graph-2d").default;

type GraphNode = NodeObject<{
  id: string;
  node: WotNode;
  isRoot: boolean;
  name: string;
  /** Card size in graph units, measured from the label */
  w: number;
  h: number;
}>;

type GraphLink = LinkObject<GraphNode, { id: string; edge: WotEdge }>;

/* Colors follow haejeok agent-graph-clean (light): hairline links, one blue for whatever is in focus */
const INK = "rgba(0, 0, 0, 0.88)";
const MUTED = "rgba(0, 0, 0, 0.45)";
const LINK_DIM = "rgba(0, 0, 0, 0.04)";
const PULSE = "rgba(0, 96, 226, 0.8)";
const REVOKED = "rgba(215, 36, 0, 0.75)";
const PULSE_SOFT = "rgba(0, 96, 226, 0.14)";
const FONT = "Geist, ui-sans-serif, system-ui, sans-serif";

const NAME_SIZE = 12;
const ID_SIZE = 10.5;
const PAD_X = 14;
const CARD_H = 38;
/** Fully rounded ends, as the first version of the map */
const RADIUS = CARD_H / 2;
const MAX_NAME = 28;
/** Minimum air between two cards, side by side and stacked */
const GAP_X = 36;
const GAP_Y = 30;
/** Below this zoom names become unreadable, so the first view stops here instead of fitting everything */
const MIN_FIT_ZOOM = 0.6;

let measureCtx: CanvasRenderingContext2D | null = null;
function textWidth(text: string, font: string): number {
  measureCtx ??= document.createElement("canvas").getContext("2d");
  if (!measureCtx) return text.length * 7;
  measureCtx.font = font;
  return measureCtx.measureText(text).width;
}

function nameOf(node: WotNode): string {
  if (node.status !== "ready" || !node.key) return node.status === "loading" ? "Loading…" : "Not on keyserver";
  const name = parseUid(node.key.uids[0] ?? node.id).name;
  return name.length > MAX_NAME ? `${name.slice(0, MAX_NAME - 1)}…` : name;
}

function sizeOf(name: string, id: string): { w: number; h: number } {
  const w = Math.max(textWidth(name, `600 ${NAME_SIZE}px ${FONT}`), textWidth(id, `500 ${ID_SIZE}px ${FONT}`));
  return { w: Math.ceil(w) + PAD_X * 2, h: CARD_H };
}

/**
 * Keeps cards from overlapping as rectangles, not circles: every tick, each overlapping pair is pushed
 * apart along the axis the pair leans on, scaled by card size. Positions are corrected directly, so the last tick of
 * the simulation leaves no overlap even when thousands of links pull the cards together.
 */
function rectCollide(gapX: number, gapY: number, passes = 3) {
  let nodes: GraphNode[] = [];
  const force = () => {
    for (let pass = 0; pass < passes; pass++) {
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          const dx = (b.x ?? 0) - (a.x ?? 0);
          const dy = (b.y ?? 0) - (a.y ?? 0);
          const ox = (a.w + b.w) / 2 + gapX - Math.abs(dx);
          if (ox <= 0) continue;
          const oy = (a.h + b.h) / 2 + gapY - Math.abs(dy);
          if (oy <= 0) continue;
          // The fixed root never moves; its neighbor takes the whole push
          const aFixed = a.fx !== undefined;
          const bFixed = b.fx !== undefined;
          const shareA = aFixed ? 0 : bFixed ? 1 : 0.5;
          const shareB = 1 - shareA;
          // Push along the axis the pair already leans on, relative to card size. Always taking the shorter
          // move stacks wide cards into a column.
          if (Math.abs(dx) / (a.w + b.w) >= Math.abs(dy) / (a.h + b.h)) {
            const sign = dx === 0 ? (i % 2 ? 1 : -1) : Math.sign(dx);
            a.x = (a.x ?? 0) - sign * ox * shareA;
            b.x = (b.x ?? 0) + sign * ox * shareB;
          } else {
            const sign = dy === 0 ? (j % 2 ? 1 : -1) : Math.sign(dy);
            a.y = (a.y ?? 0) - sign * oy * shareA;
            b.y = (b.y ?? 0) + sign * oy * shareB;
          }
        }
      }
    }
  };
  force.initialize = (n: GraphNode[]) => {
    nodes = n;
  };
  return force;
}

/** Number of card pairs that still overlap; exposed on the graph element for tests */
function countOverlaps(nodes: GraphNode[]): number {
  let count = 0;
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      if (Math.abs((a.x ?? 0) - (b.x ?? 0)) < (a.w + b.w) / 2 && Math.abs((a.y ?? 0) - (b.y ?? 0)) < (a.h + b.h) / 2) count++;
    }
  }
  return count;
}

const EMPTY_DATA: { nodes: GraphNode[]; links: GraphLink[] } = { nodes: [], links: [] };

const endpoint = (end: GraphLink["source"]) => (typeof end === "object" ? (end as GraphNode).id : String(end));

export function WotGraph({
  snapshot,
  selectedId,
  onSelect,
}: {
  snapshot: WotSnapshot;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const graph = useRef<ForceGraphMethods<GraphNode, GraphLink> | undefined>(undefined);
  /** Node count the view was last fitted to; the view refits once the layout settles after the map grew */
  const fittedCount = useRef(0);
  // A plain mutable cache: force-graph writes positions into these objects, so they must outlive renders
  const [cache] = useState(() => new Map<string, GraphNode>());
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      setSize({ width: Math.round(entry.contentRect.width), height: Math.round(entry.contentRect.height) });
    });
    observer.observe(el);
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReducedMotion(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => {
      observer.disconnect();
      media.removeEventListener("change", sync);
    };
  }, []);

  // The graph only takes a snapshot once every key has loaded and every signature is checked. Feeding it
  // each intermediate snapshot restarts the layout per key, and a 150-key map shakes 150 times.
  const settled = !snapshot.busy && snapshot.edges.every((e) => e.status !== "pending");
  const [shown, setShown] = useState<WotSnapshot | null>(null);
  if (settled && shown !== snapshot) setShown(snapshot);
  const view = shown && shown.rootId === snapshot.rootId ? shown : null;

  const data = useMemo(() => {
    if (!view) return EMPTY_DATA;
    const live = new Set(view.nodes.map((n) => n.id));
    for (const id of cache.keys()) if (!live.has(id)) cache.delete(id);
    const nodes = view.nodes.map((node) => {
      const isRoot = node.id === view.rootId;
      const name = nameOf(node);
      const { w, h } = sizeOf(name, node.key?.revocation ? `${node.id.slice(-8)} · revoked` : node.id.slice(-8));
      const existing = cache.get(node.id);
      if (existing) {
        Object.assign(existing, { node, isRoot, name, w, h });
        return existing;
      }
      const created: GraphNode = { id: node.id, node, isRoot, name, w, h };
      if (isRoot) {
        created.fx = 0;
        created.fy = 0;
      }
      cache.set(node.id, created);
      return created;
    });
    const links: GraphLink[] = view.edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target, edge }));
    return { nodes, links };
  }, [view, cache]);

  /**
   * Forces are installed once the graph exists, before data reaches it, so the warm-up ticks already run
   * with them. Installing them after the data arrived meant a second, visible layout run. The graph is
   * loaded lazily, so a poll waits for it to mount.
   */
  const [forcesReady, setForcesReady] = useState(false);
  useEffect(() => {
    if (forcesReady) return;
    const timer = setInterval(() => {
      const fg = graph.current;
      if (!fg) return;
      // Layout comes from repulsion and a gentle pull toward the middle only. Signature links are drawn but
      // do not pull: in a web of trust nearly everyone signed everyone, and any pull packs the map into a ball.
      fg.d3Force("collide", rectCollide(GAP_X, GAP_Y));
      fg.d3Force("charge")?.strength?.(-1500);
      fg.d3Force("link")?.strength?.(0);
      fg.d3Force("gx", forceX<GraphNode>(0).strength(0.08));
      fg.d3Force("gy", forceY<GraphNode>(0).strength(0.08));
      setForcesReady(true);
    }, 30);
    return () => clearInterval(timer);
  }, [forcesReady]);

  useEffect(() => {
    fittedCount.current = 0;
  }, [snapshot.rootId]);

  // Hover traces a key; a selection keeps tracing it. The searched key is the default selection and every
  // edge touches it, so selecting it highlights nothing rather than everything.
  const focusId = hoverId ?? (selectedId !== snapshot.rootId ? selectedId : null);
  const neighbors = useMemo(() => {
    const set = new Set<string>();
    if (!focusId) return set;
    set.add(focusId);
    for (const link of data.links) {
      const s = endpoint(link.source);
      const t = endpoint(link.target);
      if (s === focusId) set.add(t);
      if (t === focusId) set.add(s);
    }
    return set;
  }, [data, focusId]);

  /** zoomToFit only sees node centers; this fits the cards themselves so none is cut at the edge */
  const fitCards = () => {
    const fg = graph.current;
    if (!fg || !data.nodes.length) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of data.nodes) {
      minX = Math.min(minX, (n.x ?? 0) - n.w / 2);
      maxX = Math.max(maxX, (n.x ?? 0) + n.w / 2);
      minY = Math.min(minY, (n.y ?? 0) - n.h / 2);
      maxY = Math.max(maxY, (n.y ?? 0) + n.h / 2);
    }
    const margin = Math.min(48, size.width * 0.04);
    const k = Math.min((size.width - margin * 2) / (maxX - minX), (size.height - margin * 2) / (maxY - minY), 1.25);
    if (k >= MIN_FIT_ZOOM) {
      fg.centerAt((minX + maxX) / 2, (minY + maxY) / 2, 600);
      fg.zoom(k, 600);
      return;
    }
    // A map too big to read in one screen opens on the searched key at a readable size; zoom out for the rest
    const root = data.nodes.find((n) => n.isRoot);
    fg.centerAt(root?.x ?? 0, root?.y ?? 0, 600);
    fg.zoom(MIN_FIT_ZOOM, 600);
  };

  // Thousands of hairlines turn into a gray haze, so lines fade as the map gets denser
  const linkAlpha = Math.max(0.025, Math.min(0.1, 0.1 * Math.sqrt(200 / Math.max(1, data.links.length))));
  const linkColor = `rgba(0, 0, 0, ${linkAlpha.toFixed(3)})`;

  const loadedKeys = snapshot.nodes.filter((n) => n.status !== "loading").length;
  const progress = snapshot.busy
    ? `Loading ${loadedKeys} of ${snapshot.nodes.length} keys…`
    : "Checking signatures…";

  const inFocus = (link: GraphLink) => focusId !== null && (endpoint(link.source) === focusId || endpoint(link.target) === focusId);

  return (
    <div
      ref={wrap}
      className="absolute inset-0 bg-[radial-gradient(rgba(0,0,0,0.07)_1px,transparent_1px)] [background-size:22px_22px]"
      style={{ cursor: hoverId ? "pointer" : "grab" }}
      role="img"
      aria-label={`Graph of ${snapshot.nodes.length} keys and ${snapshot.edges.length} certifications. The panel lists the same keys.`}
    >
      {size.width > 0 && (
        <ForceGraph2D<GraphNode, GraphLink>
          ref={graph}
          width={size.width}
          height={size.height}
          graphData={forcesReady ? data : EMPTY_DATA}
          backgroundColor="rgba(0,0,0,0)"
          minZoom={0.15}
          maxZoom={5}
          // The layout is computed before the first frame; what is left to watch is a short settle
          warmupTicks={Math.min(400, 80 + data.nodes.length * 2)}
          cooldownTicks={60}
          d3VelocityDecay={0.35}
          cooldownTime={2000}
          onEngineStop={() => {
            const fg = graph.current;
            if (!fg || !data.nodes.length) return;
            // The simulation can stop with links still holding cards together; settle them for good
            const settle = rectCollide(GAP_X, GAP_Y, 20);
            settle.initialize(data.nodes);
            let overlaps = countOverlaps(data.nodes);
            for (let round = 0; overlaps > 0 && round < 50; round++) {
              settle();
              overlaps = countOverlaps(data.nodes);
            }
            wrap.current?.setAttribute("data-overlaps", String(overlaps));
            { // For tests: share of keys within half the map radius. A uniform disc gives 0.25, a ball packed
              // around the middle gives much more
              const rs = data.nodes.filter((n) => !n.isRoot).map((n) => Math.hypot(n.x ?? 0, n.y ?? 0));
              const max = Math.max(...rs);
              wrap.current?.setAttribute("data-spread", `${(rs.filter((r) => r < max / 2).length / rs.length).toFixed(2)} r=${Math.round(max)}`);
            }
            if (data.nodes.length > fittedCount.current) {
              fitCards();
              fittedCount.current = data.nodes.length;
            } else {
              fg.zoom(fg.zoom(), 0); // redraw the settled positions
            }
          }}
          linkColor={(l) => (inFocus(l) ? PULSE : focusId ? LINK_DIM : linkColor)}
          linkWidth={(l) => (inFocus(l) ? 1.4 : 1)}
          linkLineDash={(l) => (l.edge.status === "unverifiable" ? [3, 4] : null)}
          // Arrows sit mid-link: their ends hide under the cards
          linkDirectionalArrowLength={(l) => (inFocus(l) ? 6 : 3.5)}
          linkDirectionalArrowRelPos={0.5}
          linkDirectionalArrowColor={(l) => (inFocus(l) ? PULSE : focusId ? LINK_DIM : "rgba(0, 0, 0, 0.22)")}
          linkDirectionalParticles={(l) => (inFocus(l) && !reducedMotion ? 2 : 0)}
          linkDirectionalParticleSpeed={0.007}
          linkDirectionalParticleWidth={3}
          linkDirectionalParticleColor={() => PULSE}
          onNodeHover={(n) => setHoverId(n ? n.id : null)}
          onNodeClick={(n) => onSelect(n.id)}
          onBackgroundClick={() => onSelect(null)}
          nodeCanvasObject={(n, ctx) => {
            const cx = n.x ?? 0;
            const cy = n.y ?? 0;
            const x = cx - n.w / 2;
            const y = cy - n.h / 2;
            const ready = n.node.status === "ready";
            const revoked = Boolean(n.node.key?.revocation);
            const dimmed = focusId !== null && !neighbors.has(n.id);
            const focused = n.id === focusId;
            const selected = n.id === selectedId && !n.isRoot;
            ctx.save();
            ctx.globalAlpha = dimmed ? 0.3 : 1;

            if (focused || selected) {
              ctx.beginPath();
              ctx.roundRect(x - 4, y - 4, n.w + 8, n.h + 8, RADIUS + 4);
              ctx.fillStyle = PULSE_SOFT;
              ctx.fill();
            }

            // White card with a hairline and a soft offset shadow, as haejeok clean cards
            ctx.beginPath();
            ctx.roundRect(x, y, n.w, n.h, RADIUS);
            ctx.shadowColor = "rgba(0, 0, 0, 0.1)";
            ctx.shadowBlur = 6;
            ctx.shadowOffsetY = 1.5;
            ctx.fillStyle = n.isRoot ? INK : "#ffffff";
            ctx.fill();
            ctx.shadowColor = "transparent";
            ctx.lineWidth = focused || selected ? 1.5 : 1;
            ctx.strokeStyle = focused || selected ? PULSE : revoked ? REVOKED : n.isRoot ? INK : "rgba(0, 0, 0, 0.1)";
            ctx.setLineDash(ready && !revoked ? [] : [3, 3]);
            ctx.stroke();
            ctx.setLineDash([]);

            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.font = `600 ${NAME_SIZE}px ${FONT}`;
            ctx.fillStyle = n.isRoot ? "#fcfcfc" : ready ? INK : MUTED;
            ctx.fillText(n.name, cx, cy - 6.5);
            ctx.font = `500 ${ID_SIZE}px ${FONT}`;
            ctx.fillStyle = n.isRoot ? "rgba(255, 255, 255, 0.62)" : MUTED;
            ctx.fillText(revoked ? `${n.id.slice(-8)} · revoked` : n.id.slice(-8), cx, cy + 7.5);
            ctx.restore();
          }}
          nodePointerAreaPaint={(n, color, ctx) => {
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.roundRect((n.x ?? 0) - n.w / 2, (n.y ?? 0) - n.h / 2, n.w, n.h, RADIUS);
            ctx.fill();
          }}
        />
      )}
      {!settled && (
        <p
          role="status"
          className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 rounded-full bg-white px-3 py-1.5 text-xs text-neutral-700 shadow-[0_0_0_0.5px_rgba(0,0,0,0.08),0_1px_2px_rgba(0,0,0,0.06),0_4px_12px_-4px_rgba(0,0,0,0.12)] tabular"
        >
          <ShimmerText>{progress}</ShimmerText>
        </p>
      )}
    </div>
  );
}
