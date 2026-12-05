// Minimal, dependency-free MCP server over stdio (newline-delimited JSON-RPC 2.0).
// Zero third-party dependencies is a deliberate security choice: nothing to
// audit but this repository, and no supply-chain surface.

import { createInterface } from 'node:readline';

const SUPPORTED_PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_LINE_BYTES = 4 * 1024 * 1024;

export class McpServer {
  constructor({ name, version, instructions }) {
    this.info = { name, version };
    this.instructions = instructions;
    this.tools = new Map();
    this.clientCapabilities = {};
    this.nextServerRequestId = 1;
    this.pending = new Map();
  }

  tool(def, handler) {
    this.tools.set(def.name, { def, handler });
  }

  /** True when the connected client can show the user a confirmation form. */
  canElicit() {
    return Boolean(this.clientCapabilities && this.clientCapabilities.elicitation);
  }

  /** Ask the human (not the model) a question through the client UI. */
  elicit(message, requestedSchema, timeoutMs = 120_000) {
    const id = `srv-${this.nextServerRequestId++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Timed out waiting for the user to confirm.'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.#send({ jsonrpc: '2.0', id, method: 'elicitation/create', params: { message, requestedSchema } });
    });
  }

  start() {
    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      if (line.length > MAX_LINE_BYTES) {
        this.#send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Message too large' } });
        return;
      }
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        this.#send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        return;
      }
      this.inflight = (this.inflight || 0) + 1;
      this.#dispatch(msg)
        .catch((err) => log('dispatch error', err))
        .finally(() => {
          this.inflight--;
          if (this.closing && this.inflight === 0) process.exit(0);
        });
    });
    // Finish in-flight requests before exiting when the client disconnects.
    rl.on('close', () => {
      this.closing = true;
      if (!this.inflight) process.exit(0);
    });
  }

  async #dispatch(msg) {
    // A response to a request we (the server) sent, e.g. elicitation.
    if (msg && msg.method === undefined && msg.id !== undefined && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message || 'Client error'));
      else p.resolve(msg.result);
      return;
    }
    const { id, method, params } = msg || {};
    const isNotification = id === undefined || id === null;
    try {
      const result = await this.#handle(method, params || {});
      if (!isNotification) this.#send({ jsonrpc: '2.0', id, result });
    } catch (err) {
      if (!isNotification) {
        this.#send({ jsonrpc: '2.0', id, error: { code: err.code || -32603, message: String(err.message || err) } });
      }
    }
  }

  async #handle(method, params) {
    switch (method) {
      case 'initialize': {
        this.clientCapabilities = params.capabilities || {};
        const requested = params.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOLS.includes(requested) ? requested : SUPPORTED_PROTOCOLS[0];
        return {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: this.info,
          instructions: this.instructions,
        };
      }
      case 'notifications/initialized':
      case 'notifications/cancelled':
        return undefined;
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: [...this.tools.values()].map((t) => t.def) };
      case 'tools/call': {
        const entry = this.tools.get(params.name);
        if (!entry) {
          const e = new Error(`Unknown tool: ${params.name}`);
          e.code = -32602;
          throw e;
        }
        try {
          const out = await entry.handler(params.arguments || {});
          return this.#redact(normalizeResult(out));
        } catch (err) {
          return this.#redact({ content: [{ type: 'text', text: `Error: ${err.message || err}` }], isError: true });
        }
      }
      default: {
        const e = new Error(`Method not found: ${method}`);
        e.code = -32601;
        throw e;
      }
    }
  }

  /** Secrets (API keys, access codes) must never appear in what the model sees. */
  setSecrets(secrets) {
    this.secrets = secrets.filter((s) => typeof s === 'string' && s.length >= 4);
  }

  #redact(result) {
    if (!this.secrets?.length) return result;
    for (const c of result.content) {
      if (c.type === 'text') for (const s of this.secrets) c.text = c.text.split(s).join('[redacted]');
    }
    return result;
  }

  #send(obj) {
    process.stdout.write(JSON.stringify(obj) + '\n');
  }
}

function normalizeResult(out) {
  if (out && Array.isArray(out.content)) return out;
  const text = typeof out === 'string' ? out : JSON.stringify(out, null, 2);
  return { content: [{ type: 'text', text }] };
}

export function log(...args) {
  // stdout is the protocol channel; diagnostics must go to stderr.
  process.stderr.write(`[printer-bridge] ${args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ')}\n`);
}
