import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { LightWindowPage } from "./LightWindowPage";

const root = document.getElementById("root");
if (root !== null) {
  createRoot(root).render(
    <StrictMode>
      <LightWindowPage />
    </StrictMode>,
  );
}
