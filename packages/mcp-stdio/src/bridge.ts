// Local stdio wrapper for desktop assistants (design §6.2): relays messages to the remote /mcp with an API key.
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';

const key = process.env.PULSEGRID_API_KEY;
if (!key) {
  console.error('Set PULSEGRID_API_KEY');
  process.exit(1);
}
const url = new URL('/mcp', process.env.PULSEGRID_URL ?? 'http://localhost:4000');
const remote = new StreamableHTTPClientTransport(url, { requestInit: { headers: { authorization: `Bearer ${key}` } } });
const local = new StdioServerTransport();

local.onmessage = message => {
  remote.send(message).catch(error => {
    console.error(`pulsegrid-mcp: ${error.message}`);
    if ('id' in message && 'method' in message) void local.send({ jsonrpc: '2.0', id: message.id!, error: { code: -32603, message: error.message } });
  });
};
remote.onmessage = message => {
  // Legacy handshake: the negotiated version must accompany later HTTP requests.
  const version = (message as { result?: { protocolVersion?: string } }).result?.protocolVersion;
  if (version) remote.setProtocolVersion(version);
  void local.send(message);
};
remote.onerror = error => console.error(`pulsegrid-mcp: ${error.message}`);
local.onclose = () => { void remote.close().then(() => process.exit(0)); };
await remote.start();
await local.start();
