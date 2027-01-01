"use client";

import { useMemo } from "react";
import { hierarchy, treemap, treemapSquarify, type HierarchyRectangularNode } from "d3-hierarchy";
import { formatBytes, type TreemapNode } from "@/lib/report-types";

const WIDTH = 840;
const HEIGHT = 420;

// Warm poster palette that reads on both porcelain and deep-ink backgrounds.
const PALETTE = ["#F59E0B", "#9F4A5E", "#B45309", "#8A7A66", "#57534E", "#C2703D"];
const TEXT_LIGHT = "#FAF7F2";
const TEXT_DARK = "#1C1917";

function textColorFor(fill: string): string {
  // amber-family fills are light → ink text; others → porcelain text
  return fill === "#F59E0B" ? TEXT_DARK : TEXT_LIGHT;
}

export default function Treemap({ root }: { root: TreemapNode }) {
  const leaves = useMemo(() => {
    if (!root.children || root.children.length === 0) return [];
    const groupColors = new Map<string, string>();
    root.children.forEach((child, index) => {
      groupColors.set(child.name, PALETTE[index % PALETTE.length] ?? PALETTE[0] ?? "#F59E0B");
    });
    const rootNode = hierarchy<TreemapNode>(root)
      .sum((node) => node.size ?? 0)
      .sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
    const layout = treemap<TreemapNode>()
      .tile(treemapSquarify)
      .size([WIDTH, HEIGHT])
      .paddingInner(2)
      .paddingTop(0);
    const laidOut = layout(rootNode);
    return laidOut
      .leaves()
      .filter((leaf) => (leaf.value ?? 0) > 0)
      .map((leaf: HierarchyRectangularNode<TreemapNode>) => {
        const group = leaf.parent?.data.name ?? root.name;
        const path = [group, leaf.data.name].filter((part) => part && part !== "(root)").join(" / ");
        return {
          key: path,
          group,
          path,
          x: leaf.x0,
          y: leaf.y0,
          w: Math.max(0, leaf.x1 - leaf.x0),
          h: Math.max(0, leaf.y1 - leaf.y0),
          bytes: leaf.value ?? 0,
          fill: groupColors.get(group) ?? PALETTE[0] ?? "#F59E0B",
        };
      });
  }, [root]);

  if (leaves.length === 0) {
    return (
      <p className="text-xs text-muted">
        No module weights available — the bundle produced no metafile inputs.
      </p>
    );
  }

  return (
    <div>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={`Module weight treemap for ${root.name}`}
        className="w-full"
      >
        {leaves.map((leaf) => (
          <g key={leaf.key}>
            <rect
              x={leaf.x}
              y={leaf.y}
              width={leaf.w}
              height={leaf.h}
              rx={6}
              fill={leaf.fill}
              opacity={0.92}
            >
              <title>{`${leaf.path} — ${formatBytes(leaf.bytes)} source bytes (pre-minify)`}</title>
            </rect>
            {leaf.w > 64 && leaf.h > 34 && (
              <text
                x={leaf.x + 8}
                y={leaf.y + 18}
                fontSize={11}
                fontFamily="ui-monospace, Menlo, monospace"
                fill={textColorFor(leaf.fill)}
                style={{ pointerEvents: "none" }}
              >
                {leaf.path.length > Math.floor(leaf.w / 6.6)
                  ? `${leaf.path.slice(0, Math.max(1, Math.floor(leaf.w / 6.6) - 1))}…`
                  : leaf.path}
              </text>
            )}
            {leaf.w > 64 && leaf.h > 52 && (
              <text
                x={leaf.x + 8}
                y={leaf.y + 36}
                fontSize={12}
                fontWeight={700}
                fontFamily="ui-monospace, Menlo, monospace"
                fill={textColorFor(leaf.fill)}
                style={{ pointerEvents: "none" }}
              >
                {formatBytes(leaf.bytes)}
              </text>
            )}
          </g>
        ))}
      </svg>
      <div className="mt-3 flex flex-wrap gap-2">
        {[...new Set(leaves.map((leaf) => leaf.group))].map((group) => {
          const leaf = leaves.find((l) => l.group === group);
          return (
            <span key={group} className="micro flex items-center gap-2 text-muted">
              <span
                aria-hidden
                className="inline-block h-2.5 w-2.5 rounded-full"
                style={{ background: leaf?.fill }}
              />
              {group}
            </span>
          );
        })}
      </div>
    </div>
  );
}
