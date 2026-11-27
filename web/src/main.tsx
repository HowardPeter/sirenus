import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { productionDeps } from "./app/production-deps";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App deps={productionDeps} />
  </StrictMode>,
);
