/** Fixture entry (dev only, design "Fixture mode"). Reached only from `fixture.html`. */
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { Affix, Alert, MantineProvider } from "@mantine/core";
import { App } from "../app/App";
import { createScenario } from "../data/fixture/scenarios";
import { theme } from "../styles/theme";
import { createFixtureDeps } from "./fixture-deps";

/** Marker the production-build test searches for. */
export const FIXTURE_MARKER = "sirenus-fixture-marker";

const scenario = createScenario(new URLSearchParams(window.location.search).get("scenario"));
scenario.start();

let showNotice: (text: string) => void = () => undefined;
const deps = createFixtureDeps(scenario, () => showNotice("Fixture mode: Sign out does nothing here."));

function Root() {
  const [notice, setNotice] = useState<string | undefined>(undefined);
  showNotice = setNotice;
  return (
    <MantineProvider theme={theme} forceColorScheme="light">
      <App deps={deps} />
      {notice !== undefined && (
        <Affix position={{ bottom: 16, right: 16 }}>
          <Alert data-testid={FIXTURE_MARKER} color="gray" withCloseButton onClose={() => setNotice(undefined)}>
            {notice}
          </Alert>
        </Affix>
      )}
    </MantineProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
