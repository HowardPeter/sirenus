/** The one configuration error screen (2.2). It makes no request and needs no providers. */
import "../styles/levels.css";
import { labels } from "../text/ui-text";

export function ConfigErrorScreen() {
  return (
    <div className="cr-root" data-level={0} role="alert" style={{ padding: "2rem" }}>
      <p>{labels.configError}</p>
    </div>
  );
}
