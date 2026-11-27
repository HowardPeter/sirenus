/**
 * Provider wiring: the light slot provider sits next to the Data_Source provider (design
 * "Levels, light and countdown"). Screens read both from context only.
 */
import type { ReactNode } from "react";
import { DataSourceProvider, type DataSource } from "../data/data-source";
import { LightPortsProvider, type LightPorts } from "../light/ports";

export function Providers(props: {
  readonly dataSource: DataSource;
  readonly lightPorts: LightPorts;
  readonly children?: ReactNode;
}) {
  return (
    <DataSourceProvider source={props.dataSource}>
      <LightPortsProvider ports={props.lightPorts}>{props.children}</LightPortsProvider>
    </DataSourceProvider>
  );
}
