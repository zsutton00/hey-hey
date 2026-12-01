import { loadInk } from './ink';
import type { PresentationCommand } from './keybindings';
import type { PresentationState } from './presentation-state';
import { InteractiveScreen, RootErrorBoundary } from './root';

export type RendererEvent =
  | { kind: 'ready' }
  | { kind: 'drawn' }
  | { kind: 'failure'; message: string }
  | { kind: 'command'; command: PresentationCommand };

export async function runRenderer(): Promise<void> {
  const ink = await loadInk();
  let instance: ReturnType<typeof ink.render> | undefined;
  const send = (event: RendererEvent): void => {
    if (process.connected) {
      process.send?.(event);
    }
  };
  process.on('disconnect', () => {
    instance?.unmount();
  });
  process.on('message', (state: PresentationState) => {
    const screen = (
      <RootErrorBoundary
        onRenderError={(error) => send({ kind: 'failure', message: error.message })}
      >
        <InteractiveScreen
          state={state}
          dispatch={(command) => send({ kind: 'command', command })}
        />
      </RootErrorBoundary>
    );
    if (instance) {
      instance.rerender(screen);
    } else {
      instance = ink.render(screen, { exitOnCtrlC: false, patchConsole: false, maxFps: 0 });
    }
    setImmediate(() => process.stdout.write('', () => send({ kind: 'drawn' })));
  });
  send({ kind: 'ready' });
}
