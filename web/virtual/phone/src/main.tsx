import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@mantine/core/styles.css";
import "@fontsource-variable/geist";
import "./phone.css";
import { createPhoneAdapter } from "./phone-adapter";
import { PhoneProvider } from "./phone-provider";
import { PhoneWindowPage } from "./phone-window";

const adapter = createPhoneAdapter();

const root = document.getElementById("root");
if (root !== null) {
  createRoot(root).render(
    <StrictMode>
      <PhoneProvider>
        <PhoneWindowPage adapter={adapter} />
      </PhoneProvider>
    </StrictMode>,
  );
}
