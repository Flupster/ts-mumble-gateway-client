import tls from "node:tls";

// Just enough of Mumble's control protocol (TLS + protobuf) for live tests: log in,
// learn our session, send text messages. No voice. Messages are hand-encoded.

const MessageType = { Version: 0, Ping: 3, Reject: 4, ServerSync: 5, TextMessage: 11 } as const;

function varint(value: number): number[] {
  const out: number[] = [];
  let v = BigInt(value);
  do {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) byte |= 0x80;
    out.push(byte);
  } while (v > 0n);
  return out;
}

const field = {
  varint: (n: number, value: number) => [...varint(n << 3), ...varint(value)],
  string: (n: number, value: string) => {
    const bytes = [...new TextEncoder().encode(value)];
    return [...varint((n << 3) | 2), ...varint(bytes.length), ...bytes];
  },
};

/** Reads varint fields from a protobuf message (skipping others). */
function readVarints(body: Uint8Array): Map<number, number> {
  const fields = new Map<number, number>();
  let i = 0;
  const next = () => {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      const byte = body[i++]!;
      result |= BigInt(byte & 0x7f) << shift;
      if (!(byte & 0x80)) return result;
      shift += 7n;
    }
  };
  while (i < body.length) {
    const key = Number(next());
    const [n, wire] = [key >> 3, key & 7];
    if (wire === 0) fields.set(n, Number(next()));
    else if (wire === 2) i += Number(next());
    else if (wire === 5) i += 4;
    else if (wire === 1) i += 8;
    else break;
  }
  return fields;
}

export class MumbleClient {
  session = 0;
  private buffer = Buffer.alloc(0);
  private ping?: ReturnType<typeof setInterval>;

  private constructor(private readonly socket: tls.TLSSocket) {}

  /** Connects and logs in; rejects if the server refuses the login. */
  static connect(host: string, port: number, username: string, password: string): Promise<MumbleClient> {
    return new Promise((resolve, reject) => {
      const socket = tls.connect({ host, port, rejectUnauthorized: false }, () => {
        client.send(MessageType.Version, [
          ...field.varint(1, 0x010500),
          ...field.string(2, "mgc-live-test"),
          ...field.string(3, "Bun"),
          ...field.string(4, "test"),
        ]);
        client.send(2, [...field.string(1, username), ...field.string(2, password), ...field.varint(5, 1)]);
        client.ping = setInterval(() => client.send(MessageType.Ping, []), 10_000);
      });
      const client = new MumbleClient(socket);

      socket.on("error", reject);
      socket.on("close", () => {
        clearInterval(client.ping);
        reject(new Error("connection closed before login"));
      });
      socket.on("data", (chunk: Buffer) => {
        client.buffer = Buffer.concat([client.buffer, chunk]);
        while (client.buffer.length >= 6) {
          const type = client.buffer.readUInt16BE(0);
          const length = client.buffer.readUInt32BE(2);
          if (client.buffer.length < 6 + length) break;
          const body = client.buffer.subarray(6, 6 + length);
          client.buffer = client.buffer.subarray(6 + length);

          if (type === MessageType.ServerSync) {
            client.session = readVarints(body).get(1) ?? 0;
            resolve(client);
          } else if (type === MessageType.Reject) {
            reject(new Error(`login rejected (type ${readVarints(body).get(1)})`));
          }
        }
      });
    });
  }

  /** Sends a text message to a channel. */
  sendChannelMessage(channel: number, text: string) {
    this.send(MessageType.TextMessage, [...field.varint(3, channel), ...field.string(5, text)]);
  }

  close() {
    clearInterval(this.ping);
    this.socket.end();
  }

  private send(type: number, body: number[]) {
    const header = Buffer.alloc(6);
    header.writeUInt16BE(type, 0);
    header.writeUInt32BE(body.length, 2);
    this.socket.write(Buffer.concat([header, Buffer.from(body)]));
  }
}
