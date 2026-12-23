"use client";

import { forceCollide } from "d3-force-3d";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ForceGraphMethods, LinkObject, NodeObject } from "react-force-graph-2d";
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
const LINK = "rgba(0, 0, 0, 0.1)";
const LINK_DIM = "rgba(0, 0, 0, 0.04)";
const PULSE = "rgba(0, 96, 226, 0.8)";
const PULSE_SOFT = "rgba(0, 96, 226, 0.14)";
const FONT = "Geist, ui-sans-serif, system-ui, sans-serif";

const NAME_SIZE = 12;
const ID_SIZE = 10.5;
const PAD_X = 14;
const CARD_H = 38;
/** Fully rounded ends, as the first version of the map */
const RADIUS = CARD_H / 2;
const MAX_NAME = 28;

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

  const data = useMemo(() => {
    const live = new Set(snapshot.nodes.map((n) => n.id));
    for (const id of cache.keys()) if (!live.has(id)) cache.delete(id);
    const nodes = snapshot.nodes.map((node) => {
      const isRoot = node.id === snapshot.rootId;
      const name = nameOf(node);
      const { w, h } = sizeOf(name, node.id.slice(-8));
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
    const links: GraphLink[] = snapshot.edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target, edge }));
    return { nodes, links };
  }, [snapshot, cache]);

  // Cards are wide, so they repel harder than force-graph's dot-sized defaults and never overlap
  useEffect(() => {
    const fg = graph.current;
    if (!fg) return;
    fg.d3Force("collide", forceCollide<GraphNode>((n) => n.w / 2 + 8).strength(0.9));
    fg.d3Force("charge")?.strength?.(-520);
    fg.d3Force("link")?.distance?.(130);
    fg.d3ReheatSimulation();
  }, [data, size.width]);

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
    fg.centerAt((minX + maxX) / 2, (minY + maxY) / 2, 600);
    fg.zoom(k, 600);
  };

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
          graphData={data}
          backgroundColor="rgba(0,0,0,0)"
          minZoom={0.15}
          maxZoom={5}
          cooldownTicks={160}
          d3VelocityDecay={0.35}
          cooldownTime={3000}
          onEngineStop={() => {
            // Wait for the keys still loading, so the first fit is not made around the searched key alone
            if (snapshot.busy || data.nodes.length <= fittedCount.current) return;
            fitCards();
            fittedCount.current = data.nodes.length;
          }}
          linkColor={(l) => (inFocus(l) ? PULSE : focusId ? LINK_DIM : LINK)}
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
            ctx.strokeStyle = focused || selected ? PULSE : n.isRoot ? INK : "rgba(0, 0, 0, 0.1)";
            ctx.setLineDash(ready ? [] : [3, 3]);
            ctx.stroke();
            ctx.setLineDash([]);

            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.font = `600 ${NAME_SIZE}px ${FONT}`;
            ctx.fillStyle = n.isRoot ? "#fcfcfc" : ready ? INK : MUTED;
            ctx.fillText(n.name, cx, cy - 6.5);
            ctx.font = `500 ${ID_SIZE}px ${FONT}`;
            ctx.fillStyle = n.isRoot ? "rgba(255, 255, 255, 0.62)" : MUTED;
            ctx.fillText(n.id.slice(-8), cx, cy + 7.5);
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
    </div>
  );
}
