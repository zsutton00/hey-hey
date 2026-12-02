import { contextBridge, ipcRenderer } from 'electron';
import {
  DESKTOP_BRIDGE_CHANNEL,
  type DesktopBridgeAction,
  type DesktopBridgeConnection,
} from './workspace-bridge.ts';

contextBridge.exposeInMainWorld('heyHeyDesktop', {
  action: (action: DesktopBridgeAction): Promise<boolean> =>
    ipcRenderer.invoke(DESKTOP_BRIDGE_CHANNEL.action, action),
  connection: (): Promise<DesktopBridgeConnection | null> =>
    ipcRenderer.invoke(DESKTOP_BRIDGE_CHANNEL.state),
  onConnection: (listener: (connection: DesktopBridgeConnection) => void) => {
    const notify = (_event: Electron.IpcRendererEvent, connection: DesktopBridgeConnection) =>
      listener(connection);
    ipcRenderer.on(DESKTOP_BRIDGE_CHANNEL.connection, notify);
    return () => ipcRenderer.removeListener(DESKTOP_BRIDGE_CHANNEL.connection, notify);
  },
  onFailure: (listener: () => void) => {
    const notify = () => listener();
    ipcRenderer.on(DESKTOP_BRIDGE_CHANNEL.failure, notify);
    return () => ipcRenderer.removeListener(DESKTOP_BRIDGE_CHANNEL.failure, notify);
  },
});
