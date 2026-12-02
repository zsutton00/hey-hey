import { connect, createServer, type Socket } from 'node:net';

/** Publishes the private UI server on the stable origin, including HTTP upgrades. */
export class WorkspaceIngress {
  private open = false;
  private readonly sockets = new Set<Socket>();
  private readonly server;

  constructor(privatePort: number) {
    this.server = createServer((client) => {
      if (!this.open) {
        client.destroy();
        return;
      }

      const upstream = connect(privatePort, '127.0.0.1');
      this.sockets.add(client);
      client.on('error', () => upstream.destroy());
      upstream.on('error', () => client.destroy());
      client.on('close', () => {
        this.sockets.delete(client);
        upstream.destroy();
      });
      upstream.on('close', () => client.destroy());
      client.pipe(upstream).pipe(client);
    });
  }

  async listen(port: number): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, '127.0.0.1', resolve);
    });
  }

  admit(): void {
    this.open = true;
  }

  async close(): Promise<void> {
    this.open = false;
    for (const client of this.sockets) {
      client.destroy();
    }
    if (this.server.listening) {
      await new Promise<void>((resolve) => this.server.close(() => resolve()));
    }
  }
}
