/**
 * Screen-area error boundary (spec control-room-ui-fix, design "App" item 4; requirement 2.16).
 * Shows one short notice and resets when `resetKey` (the path) changes. It logs nothing, so no
 * summary, token or phone number can leak (control-room-ui 19.5).
 */
import { Component, type ErrorInfo, type ReactNode } from "react";
import { Alert } from "@mantine/core";
import { labels } from "../text/ui-text";

interface Props {
  readonly resetKey: string;
  readonly children?: ReactNode;
}

interface State {
  readonly failed: boolean;
  readonly key: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { failed: false, key: this.props.resetKey };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  static getDerivedStateFromProps(props: Props, state: State): State | null {
    return props.resetKey !== state.key ? { failed: false, key: props.resetKey } : null;
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Intentionally empty: nothing is logged.
  }

  render() {
    if (this.state.failed) {
      return (
        <Alert role="alert" color="red">
          {labels.screenError}
        </Alert>
      );
    }
    return this.props.children;
  }
}
