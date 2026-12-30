// SPDX-License-Identifier: AGPL-3.0-or-later
import React, { useMemo, useState } from 'react';
import { MaterialKeyIcon, MaterialSymbolIcon } from './icons/MaterialKeyIcon';
import type { DatabaseSchema, TableSchema } from '../../shared/types';

interface TableSidebarProps {
  readonly schema: DatabaseSchema;
  readonly selectedTable: string | null;
  readonly onSelectTable: (tableName: string) => void;
  readonly onRefreshSchema: () => void;
}

/**
 * Accessible left sidebar displaying database tables, views, fields, data types,
 * and official Material Symbols PK (filled) / FK (outlined) key icons.
 */
export const TableSidebar: React.FC<TableSidebarProps> = ({
  schema,
  selectedTable,
  onSelectTable,
  onRefreshSchema,
}) => {
  const [filterText, setFilterText] = useState('');
  const [expandedTables, setExpandedTables] = useState<ReadonlySet<string>>(() => new Set());
  const [showSystemTables, setShowSystemTables] = useState(false);

  const normalizedFilter = filterText.trim().toLowerCase();

  const visibleTables = useMemo(() => {
    return schema.tables.filter((t) => {
      if (!showSystemTables && t.isSystem) {
        return false;
      }
      if (!normalizedFilter) {
        return true;
      }
      return (
        t.name.toLowerCase().includes(normalizedFilter) ||
        t.columns.some((c) => c.name.toLowerCase().includes(normalizedFilter))
      );
    });
  }, [schema.tables, showSystemTables, normalizedFilter]);

  const visibleViews = useMemo(() => {
    return schema.views.filter((v) => {
      if (!normalizedFilter) {
        return true;
      }
      return (
        v.name.toLowerCase().includes(normalizedFilter) ||
        v.columns.some((c) => c.name.toLowerCase().includes(normalizedFilter))
      );
    });
  }, [schema.views, normalizedFilter]);

  const toggleExpand = (tableName: string, e: React.MouseEvent | React.KeyboardEvent) => {
    e.stopPropagation();
    setExpandedTables((prev) => {
      const next = new Set(prev);
      if (next.has(tableName)) {
        next.delete(tableName);
      } else {
        next.add(tableName);
      }
      return next;
    });
  };

  const renderTableItem = (table: TableSchema) => {
    const isSelected = selectedTable === table.name;
    const isExpanded = expandedTables.has(table.name) || Boolean(normalizedFilter);

    return (
      <div key={table.name} role="treeitem" aria-expanded={isExpanded} aria-selected={isSelected}>
        <div
          className={`sq-tree-row ${isSelected ? 'active' : ''}`}
          tabIndex={0}
          onClick={() => onSelectTable(table.name)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onSelectTable(table.name);
            } else if (e.key === 'ArrowRight' && !isExpanded) {
              e.preventDefault();
              toggleExpand(table.name, e);
            } else if (e.key === 'ArrowLeft' && isExpanded) {
              e.preventDefault();
              toggleExpand(table.name, e);
            }
          }}
        >
          <button
            type="button"
            className="sq-tree-expand-btn"
            aria-label={`${isExpanded ? 'Collapse' : 'Expand'} columns for ${table.name}`}
            onClick={(e) => toggleExpand(table.name, e)}
          >
            {isExpanded ? '▾' : '▸'}
          </button>
          <MaterialSymbolIcon name={table.type === 'view' ? 'view' : 'table'} size={14} />
          <span
            style={{
              flex: 1,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={table.name}
          >
            {table.name}
          </span>
          <span className="sq-col-type" title={`${table.columns.length} columns`}>
            {table.estimatedRowCount !== null ? `~${table.estimatedRowCount}` : `${table.columns.length}c`}
          </span>
        </div>

        {isExpanded ? (
          <div role="group" aria-label={`Columns of ${table.name}`}>
            {table.columns.map((col) => {
              const isPk = col.pkPosition > 0;
              const isFk = col.foreignKeys.length > 0;
              const fkTitle = col.foreignKeys
                .map((fk) => `FK → ${fk.toTable}.${fk.toColumn}`)
                .join(', ');

              return (
                <div
                  key={col.name}
                  className="sq-tree-col-row"
                  role="treeitem"
                  aria-selected={false}
                  title={`${col.name} (${col.type})${isPk ? ' · Primary Key' : ''}${
                    isFk ? ` · ${fkTitle}` : ''
                  }`}
                >
                  <span className="sq-tree-col-left">
                    {isPk ? <MaterialKeyIcon variant="filled" size={14} label="Primary key" /> : null}
                    {isFk ? (
                      <MaterialKeyIcon
                        variant="outlined"
                        size={14}
                        label={`Foreign key referencing ${fkTitle}`}
                      />
                    ) : null}
                    {!isPk && !isFk ? <MaterialSymbolIcon name="column" size={13} /> : null}
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{col.name}</span>
                  </span>
                  <span className="sq-col-type">{col.type}</span>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <aside className="sq-sidebar" aria-label="Database tables and columns">
      <div className="sq-sidebar-header">
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            type="search"
            className="sq-input"
            style={{ flex: 1, minWidth: 0 }}
            placeholder="Filter tables or columns…"
            aria-label="Filter tables or columns"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
          />
          <button
            type="button"
            className="sq-btn ghost"
            onClick={onRefreshSchema}
            title="Refresh schema"
            aria-label="Refresh schema"
          >
            ↻
          </button>
        </div>
        {schema.tables.some((t) => t.isSystem) ? (
          <label className="sq-checkbox-label" style={{ color: 'var(--sq-muted)' }}>
            <input
              type="checkbox"
              checked={showSystemTables}
              onChange={(e) => setShowSystemTables(e.target.checked)}
            />
            <span>Show system tables</span>
          </label>
        ) : null}
      </div>

      <div className="sq-sidebar-list" role="tree" aria-label="Tables and Views">
        <div className="sq-sidebar-section-title">Tables ({visibleTables.length})</div>
        {visibleTables.length === 0 ? (
          <div style={{ padding: '6px 12px', fontSize: 12, color: 'var(--sq-muted)' }}>
            No matching tables
          </div>
        ) : (
          visibleTables.map(renderTableItem)
        )}

        {visibleViews.length > 0 ? (
          <>
            <div className="sq-sidebar-section-title">Views ({visibleViews.length})</div>
            {visibleViews.map(renderTableItem)}
          </>
        ) : null}
      </div>
    </aside>
  );
};
