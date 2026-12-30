// SPDX-License-Identifier: AGPL-3.0-or-later
import React from 'react';

interface ErrorBoundaryState {
  readonly hasError: boolean;
  readonly message: string;
}

/**
 * Accessible React ErrorBoundary preventing uncaught render exceptions
 * from ever blanking the VS Code Webview UI.
 */
export class ErrorBoundary extends React.Component<
  { readonly children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { readonly children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message = error instanceof Error ? error.message : String(error);
    return { hasError: true, message };
  }

  private handleReset = () => {
    this.setState({ hasError: false, message: '' });
  };

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <main className="sq-empty" role="alert" aria-live="assertive">
          <h2 style={{ margin: 0, fontSize: 15 }}>SQLight encountered a display error</h2>
          <p style={{ margin: 0, fontSize: 12, maxWidth: 460 }}>{this.state.message}</p>
          <button type="button" className="sq-btn primary" onClick={this.handleReset}>
            Reload View
          </button>
        </main>
      );
    }
    return this.props.children;
  }
}
