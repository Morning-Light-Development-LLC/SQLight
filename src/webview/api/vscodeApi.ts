// SPDX-License-Identifier: AGPL-3.0-or-later
import type {
  ExtensionPushEvent,
  HostToWebviewMessage,
  WebviewEnvelopeRequest,
  WebviewRequest,
} from '../../shared/protocol';
import type { SqlightErrorPayload } from '../../shared/types';

interface VsCodeApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

export class WebviewRpcError extends Error {
  readonly payload: SqlightErrorPayload;

  constructor(payload: SqlightErrorPayload) {
    super(payload.message);
    this.name = 'WebviewRpcError';
    this.payload = payload;
  }
}

class WebviewBridge {
  private api: VsCodeApi | null = null;
  private nextId = 1;
  private readonly pending = new Map<
    string,
    { resolve: (data: unknown) => void; reject: (err: WebviewRpcError) => void }
  >();
  private readonly eventListeners = new Set<(event: ExtensionPushEvent) => void>();
  private listening = false;

  private ensureApi(): VsCodeApi {
    if (!this.api) {
      if (typeof acquireVsCodeApi === 'function') {
        this.api = acquireVsCodeApi();
      } else {
        // Fallback shim for browser/Vitest unit testing
        this.api = {
          postMessage: () => {},
          getState: () => undefined,
          setState: () => {},
        };
      }
    }
    if (!this.listening && typeof window !== 'undefined') {
      this.listening = true;
      window.addEventListener('message', (event: MessageEvent<HostToWebviewMessage>) => {
        // In VS Code webviews, reject messages from unexpected origins.
        if (
          typeof acquireVsCodeApi === 'function' &&
          event.origin &&
          event.origin !== window.location.origin &&
          !event.origin.startsWith('vscode-webview://')
        ) {
          return;
        }
        const msg = event.data;
        if (!msg || typeof msg !== 'object' || typeof (msg as { type?: unknown }).type !== 'string') {
          return;
        }
        if (msg.type === 'response') {
          if (typeof msg.requestId !== 'string') {
            return;
          }
          const entry = this.pending.get(msg.requestId);
          if (!entry) {
            return;
          }
          this.pending.delete(msg.requestId);
          if (msg.ok) {
            entry.resolve(msg.data);
          } else {
            entry.reject(
              new WebviewRpcError(
                msg.error ?? { code: 'INTERNAL_ERROR', message: 'Unknown extension error.' }
              )
            );
          }
        } else {
          for (const listener of this.eventListeners) {
            listener(msg);
          }
        }
      });
    }
    return this.api;
  }

  request<T = unknown>(request: WebviewRequest): Promise<T> {
    const api = this.ensureApi();
    const requestId = `req-${this.nextId++}`;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: (data) => resolve(data as T),
        reject,
      });
      const envelope: WebviewEnvelopeRequest = { requestId, request };
      api.postMessage(envelope);
    });
  }

  subscribe(listener: (event: ExtensionPushEvent) => void): () => void {
    this.ensureApi();
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }
}

export const webviewBridge = new WebviewBridge();
