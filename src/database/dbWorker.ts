// SPDX-License-Identifier: AGPL-3.0-or-later
import { mapSqliteError, SqlightDatabaseEngine } from './dbEngine';
import type { WorkerEnvelopeRequest, WorkerEnvelopeResponse, WorkerRequest } from '../shared/protocol';

if (typeof process.send !== 'function') {
  throw new Error('dbWorker must be executed as a forked Node.js child process with an IPC channel.');
}

const sendMessage = process.send.bind(process);
const engine = new SqlightDatabaseEngine();

async function handleRequest(request: WorkerRequest): Promise<unknown> {
  switch (request.type) {
    case 'open':
      return engine.open({
        filePath: request.filePath,
        cacheSizeMB: request.cacheSizeMB,
        foreignKeysEnabled: request.foreignKeysEnabled,
        readonly: request.readonly,
        encryption: request.encryption,
      });
    case 'getSchema':
      return engine.getSchema(true);
    case 'getTableCount':
      return engine.getTableCount(request.tableName);
    case 'fetchRows':
      return engine.fetchRows(request.payload);
    case 'getCellValue':
      return engine.getCellValue(request.tableName, request.columnName, request.rowId);
    case 'exportCellValue':
      return engine.exportCellValue({
        tableName: request.tableName,
        columnName: request.columnName,
        rowId: request.rowId,
        destPath: request.destPath,
      });
    case 'lookupForeignKey':
      return engine.lookupForeignKey(request.payload);
    case 'analyzeDeleteImpact':
      return engine.analyzeDeleteImpact(request.tableName, request.rowIds);
    case 'applyChanges':
      return engine.applyChanges(request.operations);
    case 'executeQuery':
      return engine.executeQuery(request.sql, request.maxRows, request.offset);
    case 'explainQuery':
      return engine.explainQuery(request.sql);
    case 'setForeignKeys':
      return engine.setForeignKeys(request.enabled);
    case 'backupTo':
      return engine.backupTo(request.destPath);
    case 'exportTable':
      return engine.exportTable({
        tableName: request.tableName,
        destPath: request.destPath,
        format: request.format,
        sort: request.sort,
        neutralizeFormulas: request.neutralizeFormulas,
      });
    case 'close':
      return engine.close();
  }
}

process.on('message', async (envelope: WorkerEnvelopeRequest) => {
  if (!envelope || typeof envelope.id !== 'string' || !envelope.request) {
    return;
  }
  try {
    const data = await handleRequest(envelope.request);
    const response: WorkerEnvelopeResponse = {
      id: envelope.id,
      ok: true,
      data,
    };
    sendMessage(response);
  } catch (err) {
    const mapped = mapSqliteError(err);
    const response: WorkerEnvelopeResponse = {
      id: envelope.id,
      ok: false,
      error: mapped.toPayload(),
    };
    sendMessage(response);
  }
});

const shutdown = () => {
  try {
    engine.close();
  } catch {
    // Ignore shutdown errors
  }
  process.exit(0);
};

process.on('disconnect', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
