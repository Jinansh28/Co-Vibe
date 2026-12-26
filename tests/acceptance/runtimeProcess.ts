/**
 * One person's computer: the shipped runtime server in its own process, with its own identity,
 * folder and port. Tests start it with `startRuntime`. It is not a test file.
 */
import type { AddressInfo } from 'node:net';

// The runtime reads the browser's pairing code from a terminal only. The parent process types it.
Object.defineProperty(process.stdin, 'isTTY', { value: true });
const { createRuntimeServer, TokenManager } = await import('../../apps/runtime/src/index.js');

const tokens = new TokenManager();
const server = createRuntimeServer(tokens);
server.listen(0, '127.0.0.1', () => {
  process.send!({ port: (server.address() as AddressInfo).port, identity: tokens.getIdentity() });
});
// The parent may be stopped without a chance to clean up.
process.once('disconnect', () => process.exit());

export {};
