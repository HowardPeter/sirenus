import type { ReactNode } from "react";
import { createTheme, MantineProvider, type MantineColorSchemeManager } from "@mantine/core";

// Own Mantine provider and theme: nothing is imported from web/src/ (10.6). Dark scheme forced.
const phoneTheme = createTheme({
  primaryColor: "gray",
  defaultRadius: "md",
});

/** Keeps the colour scheme in memory: the default manager reads localStorage (8.8). */
const memoryColorSchemeManager: MantineColorSchemeManager = {
  get: (defaultValue) => defaultValue,
  set: () => undefined,
  subscribe: () => undefined,
  unsubscribe: () => undefined,
  clear: () => undefined,
};

export function PhoneProvider({ children }: { children: ReactNode }) {
  return (
    <MantineProvider
      theme={phoneTheme}
      forceColorScheme="dark"
      colorSchemeManager={memoryColorSchemeManager}
    >
      {children}
    </MantineProvider>
  );
}
