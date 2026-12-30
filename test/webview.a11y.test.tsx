// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MaterialKeyIcon } from '../src/webview/components/icons/MaterialKeyIcon';
import { MATERIAL_SYMBOLS } from '../src/webview/components/icons/materialSymbolPaths';
import { UnlockDialog } from '../src/webview/components/UnlockDialog';
import { ErDiagram } from '../src/webview/components/ErDiagram';
import { DataGrid, parseColumnFilterInput } from '../src/webview/components/DataGrid';
import { DeleteImpactModal } from '../src/webview/components/DeleteImpactModal';
import { CellInspectorModal } from '../src/webview/components/CellInspectorModal';
import type { DatabaseSchema, DeleteImpactAnalysis, FetchRowsResponse } from '../src/shared/types';

afterEach(() => {
  cleanup();
});

const mockSchema: DatabaseSchema = {
  filePath: '/tmp/demo.sqlite',
  fileName: 'demo.sqlite',
  fileSizeBytes: 8192,
  sqliteVersion: '3.49.0',
  isEncrypted: false,
  cipherUsed: null,
  readonly: false,
  foreignKeysEnabled: true,
  views: [],
  relationships: [
    {
      id: 'orders:0:customers',
      fromTable: 'orders',
      fromColumns: ['customer_id'],
      toTable: 'customers',
      toColumns: ['id'],
      onUpdate: 'NO ACTION',
      onDelete: 'CASCADE',
    },
  ],
  tables: [
    {
      name: 'customers',
      type: 'table',
      sql: 'CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT)',
      withoutRowId: false,
      isSystem: false,
      primaryKeyColumns: ['id'],
      foreignKeys: [],
      indexes: [],
      triggers: [],
      estimatedRowCount: 10,
      columns: [
        {
          cid: 0,
          name: 'id',
          type: 'INTEGER',
          notNull: true,
          defaultValue: null,
          pkPosition: 1,
          isGenerated: false,
          isHidden: false,
          foreignKeys: [],
        },
        {
          cid: 1,
          name: 'name',
          type: 'TEXT',
          notNull: true,
          defaultValue: null,
          pkPosition: 0,
          isGenerated: false,
          isHidden: false,
          foreignKeys: [],
        },
      ],
    },
    {
      name: 'orders',
      type: 'table',
      sql: 'CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id))',
      withoutRowId: false,
      isSystem: false,
      primaryKeyColumns: ['id'],
      foreignKeys: [
        {
          id: 0,
          seq: 0,
          fromColumn: 'customer_id',
          toTable: 'customers',
          toColumn: 'id',
          onUpdate: 'NO ACTION',
          onDelete: 'CASCADE',
        },
      ],
      indexes: [],
      triggers: [],
      estimatedRowCount: 25,
      columns: [
        {
          cid: 0,
          name: 'id',
          type: 'INTEGER',
          notNull: true,
          defaultValue: null,
          pkPosition: 1,
          isGenerated: false,
          isHidden: false,
          foreignKeys: [],
        },
        {
          cid: 1,
          name: 'customer_id',
          type: 'INTEGER',
          notNull: true,
          defaultValue: null,
          pkPosition: 0,
          isGenerated: false,
          isHidden: false,
          foreignKeys: [
            {
              id: 0,
              seq: 0,
              fromColumn: 'customer_id',
              toTable: 'customers',
              toColumn: 'id',
              onUpdate: 'NO ACTION',
              onDelete: 'CASCADE',
            },
          ],
        },
      ],
    },
  ],
};

describe('Webview accessibility & Material Symbols icons', () => {
  it('renders official Material Symbols key filled for PK and outlined for FK with proper ARIA roles', () => {
    const { container } = render(
      <div>
        <MaterialKeyIcon variant="filled" label="Primary key" />
        <MaterialKeyIcon variant="outlined" label="Foreign key" />
      </div>
    );

    const pkImg = screen.getByRole('img', { name: 'Primary key' });
    const fkImg = screen.getByRole('img', { name: 'Foreign key' });

    expect(pkImg.querySelector('path')?.getAttribute('d')).toBe(MATERIAL_SYMBOLS.keyFilled.d);
    expect(fkImg.querySelector('path')?.getAttribute('d')).toBe(MATERIAL_SYMBOLS.keyOutlined.d);
    expect(MATERIAL_SYMBOLS.keyFilled.d).not.toBe(MATERIAL_SYMBOLS.keyOutlined.d);
    expect(container.querySelectorAll('svg')).toHaveLength(2);
  });

  it('provides accessible encrypted database unlock dialog with alert semantics and keychain option', () => {
    const onUnlock = vi.fn();
    render(
      <UnlockDialog
        fileName="vault.db"
        error="Could not decrypt database."
        busy={false}
        onUnlock={onUnlock}
      />
    );

    expect(screen.getByRole('alert').textContent).toContain('Could not decrypt database.');

    fireEvent.change(screen.getByLabelText('Encryption Cipher'), {
      target: { value: 'chacha20' },
    });
    fireEvent.change(screen.getByLabelText('Passphrase'), {
      target: { value: 'my-secret' },
    });
    fireEvent.click(screen.getByLabelText(/Remember passphrase in OS Keychain/i));
    fireEvent.click(screen.getByRole('button', { name: 'Unlock Database' }));

    expect(onUnlock).toHaveBeenCalledWith(
      expect.objectContaining({
        cipher: 'chacha20',
        passphrase: 'my-secret',
        isRawHexKey: false,
      }),
      true
    );
  });

  it('renders ER Diagram with PK/FK icons and toggles into keyboard-accessible relationship list', () => {
    const onOpenTable = vi.fn();
    render(<ErDiagram schema={mockSchema} onOpenTable={onOpenTable} />);

    // Visual diagram shows both tables
    expect(screen.getByText('customers')).toBeTruthy();
    expect(screen.getByText('orders')).toBeTruthy();

    // Switch to accessible list view
    fireEvent.click(screen.getByRole('button', { name: 'Accessible List View' }));
    expect(screen.getByText('Table Relationships')).toBeTruthy();

    // Clicking referenced table navigates to it
    fireEvent.click(screen.getByRole('button', { name: 'customers' }));
    expect(onOpenTable).toHaveBeenCalledWith('customers');
  });

  it('renders DataGrid with ARIA grid semantics, PK/FK key icons, and clickable foreign key trigger', () => {
    const ordersTable = mockSchema.tables[1];
    const mockData: FetchRowsResponse = {
      tableName: 'orders',
      columns: ordersTable.columns,
      rows: [
        {
          rowId: { kind: 'rowid', rowid: '1' },
          cells: [
            { kind: 'integer', value: '101' },
            { kind: 'integer', value: '42' },
          ],
        },
      ],
      page: 0,
      pageSize: 100,
      hasMore: false,
      totalCount: 1,
      durationMs: 1.2,
    };

    const onFollowForeignKey = vi.fn();
    const onColumnFiltersChange = vi.fn();
    render(
      <DataGrid
        table={ordersTable}
        data={mockData}
        loading={false}
        error={null}
        page={0}
        pageSize={100}
        exactRowCount={1}
        countingRows={false}
        sort={{ column: 'id', direction: 'asc' }}
        columnFilters={{}}
        stagedOps={[]}
        autoCommit={false}
        foreignKeysEnabled={true}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
        onSortChange={vi.fn()}
        onColumnFiltersChange={onColumnFiltersChange}
        onRequestExactCount={vi.fn()}
        onRefresh={vi.fn()}
        onOpenInsertModal={vi.fn()}
        onStageUpdate={vi.fn()}
        onStageDeletes={vi.fn()}
        onFollowForeignKey={onFollowForeignKey}
        onInspectCell={vi.fn()}
        onToggleAutoCommit={vi.fn()}
        onToggleForeignKeys={vi.fn()}
        onExport={vi.fn()}
      />
    );

    const grid = screen.getByRole('grid', { name: 'orders records' });
    expect(grid.getAttribute('aria-rowcount')).toBe('1');

    // Primary key column header has aria-sort="ascending" and filled key icon
    const idHeader = screen.getByRole('columnheader', { name: /Primary key\s+id/i });
    expect(idHeader.getAttribute('aria-sort')).toBe('ascending');
    expect(screen.getByRole('img', { name: 'Primary key' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Foreign key to customers.id' })).toBeTruthy();

    // Per-column header filter inputs are present and commit on Enter
    const customerFilterInput = screen.getByLabelText('Filter customer_id');
    fireEvent.change(customerFilterInput, { target: { value: '=42' } });
    fireEvent.keyDown(customerFilterInput, { key: 'Enter' });
    expect(onColumnFiltersChange).toHaveBeenCalledWith({ customer_id: '=42' });
    expect(parseColumnFilterInput('customer_id', '=42')).toEqual({
      column: 'customer_id',
      operator: 'equals',
      value: '42',
    });
    expect(parseColumnFilterInput('customer_id', 'IS NULL')).toEqual({
      column: 'customer_id',
      operator: 'isNull',
      value: '',
    });

    // Clicking the foreign key cell button invokes onFollowForeignKey
    const fkBtn = screen.getByRole('button', {
      name: /View related customers record where id is 42/i,
    });
    fireEvent.click(fkBtn);
    expect(onFollowForeignKey).toHaveBeenCalledWith(
      ordersTable.columns[1].foreignKeys[0],
      mockData.rows[0]
    );
  });

  it('safely ignores stale rowsData when switching between tables with different column counts', () => {
    const threeColTable = {
      ...mockSchema.tables[1],
      name: 'album_artists',
      columns: [
        ...mockSchema.tables[1].columns,
        {
          cid: 2,
          name: 'position',
          type: 'INTEGER',
          notNull: true,
          defaultValue: '0',
          pkPosition: 0,
          isGenerated: false,
          isHidden: false,
          foreignKeys: [],
        },
      ],
    };

    // Simulate stale 2-column data belonging to album_artworks while rendering 3-column album_artists
    const staleTwoColData: FetchRowsResponse = {
      tableName: 'album_artworks',
      columns: mockSchema.tables[1].columns,
      rows: [
        {
          rowId: { kind: 'rowid', rowid: '1' },
          cells: [
            { kind: 'text', value: 'alb-1' },
            { kind: 'text', value: 'art-1' },
          ],
        },
      ],
      page: 0,
      pageSize: 100,
      hasMore: false,
      totalCount: 1,
      durationMs: 0.5,
    };

    render(
      <DataGrid
        table={threeColTable}
        data={staleTwoColData}
        loading={true}
        error={null}
        page={0}
        pageSize={100}
        exactRowCount={null}
        countingRows={false}
        sort={null}
        columnFilters={{}}
        stagedOps={[]}
        autoCommit={false}
        foreignKeysEnabled={true}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
        onSortChange={vi.fn()}
        onColumnFiltersChange={vi.fn()}
        onRequestExactCount={vi.fn()}
        onRefresh={vi.fn()}
        onOpenInsertModal={vi.fn()}
        onStageUpdate={vi.fn()}
        onStageDeletes={vi.fn()}
        onFollowForeignKey={vi.fn()}
        onInspectCell={vi.fn()}
        onToggleAutoCommit={vi.fn()}
        onToggleForeignKeys={vi.fn()}
        onExport={vi.fn()}
      />
    );

    expect(screen.getByRole('status').textContent).toContain('Loading records from album_artists');
  });

  it('renders DeleteImpactModal with blocking FK alert and opt-in associated records delete action', () => {
    const mockAnalysis: DeleteImpactAnalysis = {
      tableName: 'artists',
      targetCount: 1,
      hasBlockingReferences: true,
      totalAssociatedDeletes: 258,
      truncated: false,
      groups: [
        {
          tableName: 'albums',
          viaRelationship: 'artist_id → artists.id',
          onDeleteAction: 'NO ACTION',
          blocksDelete: true,
          rowCount: 18,
        },
        {
          tableName: 'tracks',
          viaRelationship: 'artist_id → artists.id',
          onDeleteAction: 'NO ACTION',
          blocksDelete: true,
          rowCount: 240,
        },
      ],
      cascadeOperations: Array.from({ length: 259 }, (_, i) => ({
        id: `d-${i}`,
        kind: 'delete' as const,
        tableName: i === 258 ? 'artists' : 'tracks',
        rowId: { kind: 'rowid' as const, rowid: String(i + 1) },
      })),
    };

    const onDeleteSelectedOnly = vi.fn();
    const onDeleteWithAssociated = vi.fn();

    render(
      <DeleteImpactModal
        analysis={mockAnalysis}
        foreignKeysEnabled={true}
        autoCommit={false}
        onCancel={vi.fn()}
        onDeleteSelectedOnly={onDeleteSelectedOnly}
        onDeleteWithAssociated={onDeleteWithAssociated}
      />
    );

    expect(screen.getByRole('alert').textContent).toContain('NO ACTION / RESTRICT');
    expect(screen.getByText('albums')).toBeTruthy();
    expect(screen.getByText('tracks')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Delete with Associated Records/i }));
    expect(onDeleteWithAssociated).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Delete Selected Only/i }));
    expect(onDeleteSelectedOnly).toHaveBeenCalledTimes(1);
  });

  it('warns when selecting weak legacy ciphers and disables password autocomplete', () => {
    render(
      <UnlockDialog fileName="legacy.db" error={null} busy={false} onUnlock={vi.fn()} />
    );

    expect(screen.getByLabelText('Passphrase').getAttribute('autocomplete')).toBe('off');
    expect(screen.queryByText(/Legacy cipher warning/i)).toBeNull();

    fireEvent.change(screen.getByLabelText('Encryption Cipher'), {
      target: { value: 'rc4' },
    });
    expect(screen.getByText(/Legacy cipher warning/i)).toBeTruthy();
  });

  it('hides mutation controls in DataGrid when readOnly is true', () => {
    render(
      <DataGrid
        table={mockSchema.tables[0]}
        data={null}
        loading={false}
        error={null}
        readOnly={true}
        page={0}
        pageSize={100}
        exactRowCount={null}
        countingRows={false}
        sort={null}
        columnFilters={{}}
        stagedOps={[]}
        autoCommit={false}
        foreignKeysEnabled={true}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
        onSortChange={vi.fn()}
        onColumnFiltersChange={vi.fn()}
        onRequestExactCount={vi.fn()}
        onRefresh={vi.fn()}
        onOpenInsertModal={vi.fn()}
        onStageUpdate={vi.fn()}
        onStageDeletes={vi.fn()}
        onFollowForeignKey={vi.fn()}
        onInspectCell={vi.fn()}
        onToggleAutoCommit={vi.fn()}
        onToggleForeignKeys={vi.fn()}
        onExport={vi.fn()}
      />
    );

    expect(screen.getByText('Read-Only Mode')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /\+ Insert Row/i })).toBeNull();
  });

  it('disables editing on >1 MB truncated cells and exposes Save Cell to File action', () => {
    const onExportToFile = vi.fn();
    render(
      <CellInspectorModal
        column={mockSchema.tables[0].columns[1]}
        value={{
          kind: 'blob',
          previewHex: 'DEADBEEF',
          byteLength: 2 * 1024 * 1024,
          truncated: true,
        }}
        loading={false}
        readOnly={false}
        onClose={vi.fn()}
        onSave={vi.fn()}
        onExportToFile={onExportToFile}
      />
    );

    expect(screen.getByRole('alert').textContent).toContain('capped at 1 MB');
    expect(screen.queryByRole('button', { name: 'Apply Edit' })).toBeNull();

    const saveBtn = screen.getByRole('button', { name: /Save Cell to File/i });
    fireEvent.click(saveBtn);
    expect(onExportToFile).toHaveBeenCalledTimes(1);
  });

  it('renders ErDiagram safely for tables named __proto__, constructor, and toString', () => {
    const protoSchema: DatabaseSchema = {
      ...mockSchema,
      relationships: [],
      tables: ['__proto__', 'constructor', 'toString'].map((name) => ({
        ...mockSchema.tables[0],
        name,
      })),
    };
    render(<ErDiagram schema={protoSchema} onOpenTable={vi.fn()} />);
    expect(screen.getByText('__proto__')).toBeTruthy();
    expect(screen.getByText('constructor')).toBeTruthy();
    expect(screen.getByText('toString')).toBeTruthy();
  });
});
