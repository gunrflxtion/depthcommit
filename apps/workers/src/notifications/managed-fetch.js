import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList } from "node:net";

const privateV4 = new BlockList();
for (const [address, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3],
]) privateV4.addSubnet(address, bits);
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const tunneledV6 = new BlockList();
tunneledV6.addSubnet("2001::", 32, "ipv6");
tunneledV6.addSubnet("2002::", 16, "ipv6");

export function isPublicAddress({ address, family }) {
  if (family === 4) return !privateV4.check(address, "ipv4");
  return family === 6 && globalV6.check(address, "ipv6") && !tunneledV6.check(address, "ipv6");
}

export async function managedFetch(url, { method, headers, body, signal }) {
  const destination = new URL(url);
  const results = await lookup(destination.hostname, { all: true });
  const selected = results.find(isPublicAddress);
  if (!selected) throw new Error("Webhook has no public address");

  return new Promise((resolve, reject) => {
    const outgoing = request(destination, {
      method, headers, signal, agent: false, family: selected.family,
      lookup: (_hostname, options, callback) => {
        if (options.all) callback(null, [selected]);
        else callback(null, selected.address, selected.family);
      },
    }, (response) => {
      response.resume();
      resolve({ ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode });
    });
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}
