// SPDX-License-Identifier: AGPL-3.0-or-later
import React, { useMemo, useRef, useState } from 'react';
import dagre from '@dagrejs/dagre';
import { MaterialKeyIcon } from './icons/MaterialKeyIcon';
import type { DatabaseSchema, RelationshipEdge, TableSchema } from '../../shared/types';

interface ErDiagramProps {
  readonly schema: DatabaseSchema;
  readonly onOpenTable: (tableName: string) => void;
}

interface NodePosition {
  x: number;
  y: number;
  width: number;
  height: number;
}

const NODE_WIDTH = 240;
const NODE_HEADER_HEIGHT = 34;
const NODE_ROW_HEIGHT = 24;

function computeInitialLayout(
  tables: readonly TableSchema[],
  relationships: readonly RelationshipEdge[]
): Map<string, NodePosition> {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'LR', ranksep: 90, nodesep: 42, marginx: 40, marginy: 40 });
  g.setDefaultEdgeLabel(() => ({}));

  for (const t of tables) {
    const height = NODE_HEADER_HEIGHT + Math.max(1, t.columns.length) * NODE_ROW_HEIGHT + 4;
    g.setNode(t.name, { width: NODE_WIDTH, height });
  }

  for (const rel of relationships) {
    if (g.hasNode(rel.fromTable) && g.hasNode(rel.toTable)) {
      g.setEdge(rel.fromTable, rel.toTable);
    }
  }

  dagre.layout(g);

  const positions = new Map<string, NodePosition>();
  for (const t of tables) {
    const n = g.node(t.name);
    if (n) {
      positions.set(t.name, {
        x: Math.round(n.x - n.width / 2),
        y: Math.round(n.y - n.height / 2),
        width: n.width,
        height: n.height,
      });
    }
  }
  return positions;
}

/**
 * Interactive visual Entity-Relationship (ER) diagram showing tables, fields, data types,
 * Material Symbols PK (filled) & FK (outlined) key icons, directional FK relationships,
 * pan/zoom, drag-to-rearrange, and an accessible keyboard/screen-reader relationship table.
 */
export const ErDiagram: React.FC<ErDiagramProps> = ({ schema, onOpenTable }) => {
  const userTables = useMemo(
    () => schema.tables.filter((t) => !t.isSystem),
    [schema.tables]
  );

  const basePositions = useMemo(
    () => computeInitialLayout(userTables, schema.relationships),
    [userTables, schema.relationships]
  );

  const [customOffsets, setCustomOffsets] = useState<Map<string, { x: number; y: number }>>(
    () => new Map()
  );
  const [pan, setPan] = useState({ x: 24, y: 24 });
  const [zoom, setZoom] = useState(1);
  const [focusedTable, setFocusedTable] = useState<string | null>(null);
  const [showAccessibleList, setShowAccessibleList] = useState(false);

  const dragStateRef = useRef<
    | { kind: 'pan'; startX: number; startY: number; origX: number; origY: number }
    | { kind: 'node'; tableName: string; startX: number; startY: number; origX: number; origY: number }
    | null
  >(null);
  const [isPanning, setIsPanning] = useState(false);

  const positions = useMemo(() => {
    const merged = new Map<string, NodePosition>();
    for (const [name, pos] of basePositions.entries()) {
      const override = customOffsets.get(name);
      merged.set(name, override ? { ...pos, x: override.x, y: override.y } : pos);
    }
    return merged;
  }, [basePositions, customOffsets]);

  const relatedTableSet = useMemo(() => {
    if (!focusedTable) {
      return new Set<string>();
    }
    const set = new Set<string>([focusedTable]);
    for (const rel of schema.relationships) {
      if (rel.fromTable === focusedTable) {
        set.add(rel.toTable);
      } else if (rel.toTable === focusedTable) {
        set.add(rel.fromTable);
      }
    }
    return set;
  }, [focusedTable, schema.relationships]);

  const handleViewportPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) {
      return;
    }
    dragStateRef.current = {
      kind: 'pan',
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
    setIsPanning(true);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handleNodePointerDown = (e: React.PointerEvent, tableName: string) => {
    e.stopPropagation();
    const pos = positions.get(tableName);
    if (!pos) {
      return;
    }
    dragStateRef.current = {
      kind: 'node',
      tableName,
      startX: e.clientX,
      startY: e.clientY,
      origX: pos.x,
      origY: pos.y,
    };
    setFocusedTable(tableName);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const drag = dragStateRef.current;
    if (!drag) {
      return;
    }
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (drag.kind === 'pan') {
      setPan({ x: drag.origX + dx, y: drag.origY + dy });
    } else {
      setCustomOffsets((prev) => {
        const next = new Map(prev);
        next.set(drag.tableName, {
          x: Math.round(drag.origX + dx / zoom),
          y: Math.round(drag.origY + dy / zoom),
        });
        return next;
      });
    }
  };

  const handlePointerUp = () => {
    dragStateRef.current = null;
    setIsPanning(false);
  };

  const handleWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.1 : -0.1;
      setZoom((z) => Math.max(0.35, Math.min(2, Math.round((z + delta) * 100) / 100)));
    } else {
      setPan((p) => ({ x: p.x - e.deltaX, y: p.y - e.deltaY }));
    }
  };

  const resetLayout = () => {
    setCustomOffsets(new Map());
    setPan({ x: 24, y: 24 });
    setZoom(1);
    setFocusedTable(null);
  };

  // Compute SVG bounding dimensions for edges
  const canvasSize = useMemo(() => {
    let maxX = 1200;
    let maxY = 800;
    for (const pos of positions.values()) {
      maxX = Math.max(maxX, pos.x + pos.width + 200);
      maxY = Math.max(maxY, pos.y + pos.height + 200);
    }
    return { width: maxX, height: maxY };
  }, [positions]);

  if (userTables.length === 0) {
    return (
      <div className="sq-empty">
        <strong>No tables found</strong>
        <span style={{ fontSize: 12 }}>Create tables to visualize their relationships.</span>
      </div>
    );
  }

  return (
    <section className="sq-er-wrap" aria-label="Database table relationships diagram">
      <div className="sq-toolbar">
        <div className="sq-toolbar-group">
          <span style={{ fontSize: 12, color: 'var(--sq-muted)' }}>
            {userTables.length} tables · {schema.relationships.length} foreign key relationship(s)
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--sq-muted)' }}>
            <MaterialKeyIcon variant="filled" size={13} /> PK
            <MaterialKeyIcon variant="outlined" size={13} /> FK
          </span>
        </div>

        <div className="sq-toolbar-group">
          <button
            type="button"
            className="sq-btn ghost"
            onClick={() => setZoom((z) => Math.max(0.35, Math.round((z - 0.15) * 100) / 100))}
            aria-label="Zoom out"
          >
            −
          </button>
          <span style={{ fontSize: 12, minWidth: 42, textAlign: 'center' }}>
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            className="sq-btn ghost"
            onClick={() => setZoom((z) => Math.min(2, Math.round((z + 0.15) * 100) / 100))}
            aria-label="Zoom in"
          >
            +
          </button>
          <button type="button" className="sq-btn ghost" onClick={resetLayout}>
            Reset View
          </button>
          <button
            type="button"
            className={`sq-btn ${showAccessibleList ? 'primary' : 'ghost'}`}
            aria-pressed={showAccessibleList}
            onClick={() => setShowAccessibleList((v) => !v)}
          >
            {showAccessibleList ? 'Show Visual Diagram' : 'Accessible List View'}
          </button>
        </div>
      </div>

      {showAccessibleList ? (
        <div style={{ flex: 1, overflow: 'auto', padding: 16 }}>
          <h2 style={{ margin: '0 0 10px 0', fontSize: 14 }}>Table Relationships</h2>
          {schema.relationships.length === 0 ? (
            <p style={{ color: 'var(--sq-muted)', fontSize: 12 }}>
              No foreign key constraints are defined in this database.
            </p>
          ) : (
            <table className="sq-grid-table" style={{ width: '100%' }}>
              <thead className="sq-grid-thead">
                <tr>
                  <th className="sq-grid-th" scope="col">Child Table (FK)</th>
                  <th className="sq-grid-th" scope="col">Columns</th>
                  <th className="sq-grid-th" scope="col">Parent Table (Referenced)</th>
                  <th className="sq-grid-th" scope="col">Referenced Columns</th>
                  <th className="sq-grid-th" scope="col">ON DELETE / ON UPDATE</th>
                </tr>
              </thead>
              <tbody>
                {schema.relationships.map((rel) => (
                  <tr key={rel.id} className="sq-grid-tr">
                    <td className="sq-grid-td">
                      <button
                        type="button"
                        className="sq-fk-btn"
                        onClick={() => onOpenTable(rel.fromTable)}
                      >
                        {rel.fromTable}
                      </button>
                    </td>
                    <td className="sq-grid-td">
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <MaterialKeyIcon variant="outlined" size={13} label="Foreign key" />
                        {rel.fromColumns.join(', ')}
                      </span>
                    </td>
                    <td className="sq-grid-td">
                      <button
                        type="button"
                        className="sq-fk-btn"
                        onClick={() => onOpenTable(rel.toTable)}
                      >
                        {rel.toTable}
                      </button>
                    </td>
                    <td className="sq-grid-td">
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <MaterialKeyIcon variant="filled" size={13} label="Primary key" />
                        {rel.toColumns.join(', ')}
                      </span>
                    </td>
                    <td className="sq-grid-td" style={{ color: 'var(--sq-muted)', fontSize: 11 }}>
                      DELETE: {rel.onDelete} · UPDATE: {rel.onUpdate}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <div
          className={`sq-er-viewport ${isPanning ? 'panning' : ''}`}
          tabIndex={0}
          aria-label="Interactive ER diagram canvas. Use arrow keys to pan, plus and minus to zoom, or Tab to navigate tables."
          onPointerDown={handleViewportPointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onWheel={handleWheel}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') {
              setPan((p) => ({ ...p, x: p.x - 40 }));
            } else if (e.key === 'ArrowLeft') {
              setPan((p) => ({ ...p, x: p.x + 40 }));
            } else if (e.key === 'ArrowDown') {
              setPan((p) => ({ ...p, y: p.y - 40 }));
            } else if (e.key === 'ArrowUp') {
              setPan((p) => ({ ...p, y: p.y + 40 }));
            } else if (e.key === '+' || e.key === '=') {
              setZoom((z) => Math.min(2, Math.round((z + 0.1) * 100) / 100));
            } else if (e.key === '-') {
              setZoom((z) => Math.max(0.35, Math.round((z - 0.1) * 100) / 100));
            } else if (e.key === '0') {
              resetLayout();
            }
          }}
        >
          <div
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: '0 0',
              position: 'relative',
              width: canvasSize.width,
              height: canvasSize.height,
            }}
          >
            {/* Relationship Connectors (SVG Layer) */}
            <svg
              width={canvasSize.width}
              height={canvasSize.height}
              style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'visible' }}
              aria-hidden="true"
            >
              <defs>
                <marker
                  id="sq-fk-arrow"
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="7"
                  markerHeight="7"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--sq-fk-color)" />
                </marker>
                <marker
                  id="sq-fk-many"
                  viewBox="0 0 12 12"
                  refX="2"
                  refY="6"
                  markerWidth="10"
                  markerHeight="10"
                  orient="auto"
                >
                  <path
                    d="M 10 6 L 1 2 M 10 6 L 1 6 M 10 6 L 1 10"
                    stroke="var(--sq-fk-color)"
                    strokeWidth="1.5"
                    fill="none"
                  />
                </marker>
              </defs>

              {schema.relationships.map((rel) => {
                const fromPos = positions.get(rel.fromTable);
                const toPos = positions.get(rel.toTable);
                if (!fromPos || !toPos) {
                  return null;
                }
                const fromTableObj = userTables.find((t) => t.name === rel.fromTable);
                const toTableObj = userTables.find((t) => t.name === rel.toTable);
                const fromColIdx = Math.max(
                  0,
                  fromTableObj?.columns.findIndex((c) => c.name === rel.fromColumns[0]) ?? 0
                );
                const toColIdx = Math.max(
                  0,
                  toTableObj?.columns.findIndex((c) => c.name === rel.toColumns[0]) ?? 0
                );

                const fromOnLeft = fromPos.x + fromPos.width / 2 <= toPos.x + toPos.width / 2;
                const x1 = fromOnLeft ? fromPos.x + fromPos.width : fromPos.x;
                const y1 = fromPos.y + NODE_HEADER_HEIGHT + fromColIdx * NODE_ROW_HEIGHT + NODE_ROW_HEIGHT / 2;
                const x2 = fromOnLeft ? toPos.x : toPos.x + toPos.width;
                const y2 = toPos.y + NODE_HEADER_HEIGHT + toColIdx * NODE_ROW_HEIGHT + NODE_ROW_HEIGHT / 2;

                const isSelf = rel.fromTable === rel.toTable;
                const isActive =
                  !focusedTable ||
                  rel.fromTable === focusedTable ||
                  rel.toTable === focusedTable;

                const pathD = isSelf
                  ? `M ${fromPos.x + fromPos.width} ${y1} C ${fromPos.x + fromPos.width + 60} ${y1 - 30}, ${fromPos.x + fromPos.width + 60} ${y2 + 30}, ${fromPos.x + fromPos.width} ${y2}`
                  : `M ${x1} ${y1} C ${x1 + (fromOnLeft ? 50 : -50)} ${y1}, ${x2 + (fromOnLeft ? -50 : 50)} ${y2}, ${x2} ${y2}`;

                return (
                  <g key={rel.id} opacity={isActive ? 1 : 0.25}>
                    <path
                      d={pathD}
                      fill="none"
                      stroke="var(--sq-fk-color)"
                      strokeWidth={isActive && focusedTable ? 2.2 : 1.5}
                      markerStart="url(#sq-fk-many)"
                      markerEnd="url(#sq-fk-arrow)"
                    />
                  </g>
                );
              })}
            </svg>

            {/* Table Cards */}
            {userTables.map((table) => {
              const pos = positions.get(table.name);
              if (!pos) {
                return null;
              }
              const isHighlighted = focusedTable !== null && relatedTableSet.has(table.name);
              const isDimmed = focusedTable !== null && !relatedTableSet.has(table.name);

              return (
                <article
                  key={table.name}
                  className={`sq-er-node ${isHighlighted ? 'highlighted' : ''}`}
                  style={{
                    left: pos.x,
                    top: pos.y,
                    width: pos.width,
                    opacity: isDimmed ? 0.45 : 1,
                  }}
                  aria-label={`Table ${table.name}`}
                  onMouseEnter={() => setFocusedTable(table.name)}
                  onMouseLeave={() => setFocusedTable(null)}
                >
                  <div
                    className="sq-er-node-header"
                    onPointerDown={(e) => handleNodePointerDown(e, table.name)}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {table.name}
                    </span>
                    <button
                      type="button"
                      className="sq-btn ghost"
                      style={{ minHeight: 20, padding: '1px 6px', fontSize: 11 }}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => onOpenTable(table.name)}
                    >
                      Open
                    </button>
                  </div>
                  <div>
                    {table.columns.map((col) => {
                      const isPk = col.pkPosition > 0;
                      const isFk = col.foreignKeys.length > 0;
                      return (
                        <div key={col.name} className="sq-er-node-col">
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              fontWeight: isPk ? 600 : 400,
                            }}
                          >
                            {isPk ? (
                              <MaterialKeyIcon variant="filled" size={12} label="Primary key" />
                            ) : null}
                            {isFk ? (
                              <MaterialKeyIcon
                                variant="outlined"
                                size={12}
                                label={`Foreign key to ${col.foreignKeys[0].toTable}.${col.foreignKeys[0].toColumn}`}
                              />
                            ) : null}
                            <span>{col.name}</span>
                          </span>
                          <span className="sq-col-type">{col.type}</span>
                        </div>
                      );
                    })}
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
};
