export const DESKTOP_BRIDGE_CHANNEL = {
  action: 'heyhey:desktop-bridge:action',
  state: 'heyhey:desktop-bridge:state',
  connection: 'heyhey:desktop-bridge:connection',
  failure: 'heyhey:desktop-bridge:failure',
};

export type DesktopBridgeAction = 'connect' | 'connect-in-browser' | 'open-browser';

/** The bridge worker's latest report. The workspace sees null until the first one arrives. */
export interface DesktopBridgeConnection {
  connected: boolean;
  /** This Mac's own machine, so the workspace can tell its outage from another machine's. */
  machineId: string | null;
}
