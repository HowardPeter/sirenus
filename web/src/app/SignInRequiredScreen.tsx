/**
 * Standalone screen for a failed sign-in (design "App", item 2a; 1.8, 2.18). No Shell, no
 * providers, no Data_Source: only the user's click starts a new sign-in.
 */
import { Button } from "@mantine/core";
import "../styles/levels.css";
import { labels } from "../text/ui-text";

export function SignInRequiredScreen(props: { onSignIn: () => void }) {
  return (
    <div className="cr-root" data-level={0} style={{ padding: "2rem" }}>
      <p role="alert">{labels.signInRequired}</p>
      <Button onClick={props.onSignIn}>{labels.signIn}</Button>
    </div>
  );
}
