"use client";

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
  /** Pill size in graph units, set while drawing and reused for hit-testing */
  w?: number;
  h?: number;
}>;

type GraphLink = LinkObject<GraphNode, { id: string; edge: WotEdge; curved: boolean }>;

const INK = "oklch(0.205 0 0)";
const MUTED = "oklch(0.556 0 0)";
const LINE = "oklch(0.87 0 0)";
const SELECT = "oklch(0.55 0.17 255)";
const FONT = "Geist, ui-sans-serif, system-ui, sans-serif";

function labelFor(node: WotNode): { title: string; sub: string } {
  const short = node.id.slice(-8);
  if (node.status === "loading") return { title: short, sub: "loading" };
  if (node.status !== "ready" || !node.key) return { title: short, sub: "not on keyserver" };
  const name = parseUid(node.key.uids[0] ?? short).name;
  return { title: name.length > 24 ? `${name.slice(0, 23)}…` : name, sub: short };
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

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
  // A plain mutable cache: force-graph writes positions into these objects, so they must outlive renders
  const [cache] = useState(() => new Map<string, GraphNode>());
  const fittedFor = useRef<string | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      setSize({ width: Math.round(entry.contentRect.width), height: Math.round(entry.contentRect.height) });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // force-graph keeps positions on the node objects, so the same object is reused for a key across snapshots
  const data = useMemo(() => {
    const live = new Set(snapshot.nodes.map((n) => n.id));
    for (const id of cache.keys()) if (!live.has(id)) cache.delete(id);
    const nodes = snapshot.nodes.map((node) => {
      const existing = cache.get(node.id);
      if (existing) {
        existing.node = node;
        existing.isRoot = node.id === snapshot.rootId;
        return existing;
      }
      const created: GraphNode = { id: node.id, node, isRoot: node.id === snapshot.rootId };
      if (created.isRoot) {
        created.fx = 0;
        created.fy = 0;
      }
      cache.set(node.id, created);
      return created;
    });
    const pairs = new Set(snapshot.edges.map((e) => `${e.source}>${e.target}`));
    const links: GraphLink[] = snapshot.edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      edge,
      curved: pairs.has(`${edge.target}>${edge.source}`),
    }));
    return { nodes, links };
  }, [snapshot, cache]);

  // Labels are wide pills, so they need more room than force-graph's dot-sized defaults
  useEffect(() => {
    const fg = graph.current;
    if (!fg) return;
    fg.d3Force("charge")?.strength?.(-420);
    fg.d3Force("link")?.distance?.(110);
  }, [data, size.width]);

  // A new map gets fitted to the viewport once its layout settles; expanding later keeps the user's view
  useEffect(() => {
    fittedFor.current = null;
  }, [snapshot.rootId]);

  const endpoint = (end: GraphLink["source"]) => (typeof end === "object" ? (end as GraphNode).id : String(end));
  const touchesSelection = (link: GraphLink) =>
    selectedId !== null && (endpoint(link.source) === selectedId || endpoint(link.target) === selectedId);

  return (
    <div
      ref={wrap}
      className="absolute inset-0"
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
          minZoom={0.2}
          maxZoom={6}
          cooldownTicks={120}
          onEngineStop={() => {
            if (fittedFor.current === null) {
              graph.current?.zoomToFit(500, 64);
              fittedFor.current = snapshot.rootId;
            }
          }}
          linkColor={(link) => (touchesSelection(link) ? INK : LINE)}
          linkWidth={(link) => (touchesSelection(link) ? 1.6 : 1)}
          linkLineDash={(link) => (link.edge.status === "unverifiable" ? [3, 3] : null)}
          linkCurvature={(link) => (link.curved ? 0.18 : 0)}
          linkDirectionalArrowLength={5}
          linkDirectionalArrowRelPos={0.55}
          linkDirectionalArrowColor={(link) => (touchesSelection(link) ? INK : MUTED)}
          onNodeClick={(node) => onSelect(node.id)}
          onBackgroundClick={() => onSelect(null)}
          nodeCanvasObject={(node, ctx, scale) => {
            const { title, sub } = labelFor(node.node);
            const titleSize = 12 / Math.max(scale, 0.8);
            const subSize = 10 / Math.max(scale, 0.8);
            ctx.font = `600 ${titleSize}px ${FONT}`;
            const titleWidth = ctx.measureText(title).width;
            ctx.font = `500 ${subSize}px ${FONT}`;
            const subWidth = ctx.measureText(sub).width;
            const padX = 9 / Math.max(scale, 0.8);
            const w = Math.max(titleWidth, subWidth) + padX * 2;
            const h = titleSize + subSize + padX * 1.4;
            node.w = w;
            node.h = h;
            const x = (node.x ?? 0) - w / 2;
            const y = (node.y ?? 0) - h / 2;
            const ready = node.node.status === "ready";
            const selected = node.id === selectedId;

            if (selected) {
              roundRect(ctx, x - 3 / scale, y - 3 / scale, w + 6 / scale, h + 6 / scale, h / 2 + 3 / scale);
              ctx.fillStyle = SELECT;
              ctx.fill();
            }
            roundRect(ctx, x, y, w, h, h / 2);
            ctx.fillStyle = node.isRoot ? INK : "#ffffff";
            ctx.fill();
            ctx.lineWidth = 1 / scale;
            ctx.setLineDash(ready ? [] : [3 / scale, 3 / scale]);
            ctx.strokeStyle = node.isRoot ? INK : node.node.expanded ? INK : "oklch(0.8 0 0)";
            ctx.stroke();
            ctx.setLineDash([]);

            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            const cx = node.x ?? 0;
            const cy = node.y ?? 0;
            ctx.font = `600 ${titleSize}px ${FONT}`;
            ctx.fillStyle = node.isRoot ? "#ffffff" : ready ? INK : MUTED;
            ctx.fillText(title, cx, cy - subSize / 2 - 0.5 / scale);
            ctx.font = `500 ${subSize}px ${FONT}`;
            ctx.fillStyle = node.isRoot ? "oklch(0.8 0 0)" : MUTED;
            ctx.fillText(sub, cx, cy + titleSize / 2 + 0.5 / scale);
          }}
          nodePointerAreaPaint={(node, color, ctx) => {
            const w = node.w ?? 40;
            const h = node.h ?? 20;
            ctx.fillStyle = color;
            roundRect(ctx, (node.x ?? 0) - w / 2, (node.y ?? 0) - h / 2, w, h, h / 2);
            ctx.fill();
          }}
        />
      )}
    </div>
  );
}
