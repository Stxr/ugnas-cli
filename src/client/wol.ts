import dgram from "node:dgram";

export function normalizeMacAddress(mac: string): string {
  const hex = mac.trim().replace(/[:-]/g, "").toLowerCase();
  if (!/^[0-9a-f]{12}$/.test(hex)) {
    throw new Error(`Invalid MAC address: "${mac}". Expected format like aa:bb:cc:dd:ee:ff`);
  }
  return hex.match(/.{2}/g)!.join(":");
}

/**
 * Build standard 102-byte Wake-on-LAN Magic Packet:
 * 6 bytes of 0xFF followed by 16 repetitions of the 6-byte target MAC address.
 */
export function buildMagicPacket(mac: string): Buffer {
  const normalized = normalizeMacAddress(mac);
  const macBytes = Buffer.from(normalized.replace(/:/g, ""), "hex");
  const packet = Buffer.alloc(6 + 16 * 6);
  packet.fill(0xff, 0, 6);
  for (let i = 0; i < 16; i += 1) {
    macBytes.copy(packet, 6 + i * 6);
  }
  return packet;
}

export interface WolOptions {
  broadcast?: string;
  port?: number;
  count?: number;
}

export async function sendWakeOnLan(mac: string, opts: WolOptions = {}): Promise<{
  mac: string;
  broadcast: string;
  port: number;
  packetsSent: number;
}> {
  const normalized = normalizeMacAddress(mac);
  const packet = buildMagicPacket(normalized);
  const broadcast = opts.broadcast ?? "255.255.255.255";
  const port = opts.port ?? 9;
  const count = Math.max(1, opts.count ?? 3);

  await new Promise<void>((resolve, reject) => {
    const socket = dgram.createSocket("udp4");
    socket.once("error", (err) => {
      socket.close();
      reject(err);
    });
    socket.bind(0, () => {
      try {
        socket.setBroadcast(true);
      } catch (err) {
        socket.close();
        reject(err);
        return;
      }

      let sent = 0;
      const sendNext = () => {
        socket.send(packet, 0, packet.length, port, broadcast, (err) => {
          if (err) {
            socket.close();
            reject(err);
            return;
          }
          sent += 1;
          if (sent >= count) {
            socket.close();
            resolve();
          } else {
            setTimeout(sendNext, 100);
          }
        });
      };
      sendNext();
    });
  });

  return { mac: normalized, broadcast, port, packetsSent: count };
}
