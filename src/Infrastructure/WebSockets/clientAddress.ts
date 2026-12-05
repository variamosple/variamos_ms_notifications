import type { IncomingHttpHeaders } from "node:http";
import { BlockList, isIPv4, isIPv6 } from "node:net";

/**
 * The proxies whose X-Forwarded-For is believed: the private addresses, as
 * "loopback, linklocal, uniquelocal" for HTTP (httpHardening.ts). nginx
 * reaches the service over the Docker network; a client on the Internet
 * cannot pass for another address by sending the header.
 */
const PROXIES = new BlockList();
for (const [network, prefix] of [
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["10.0.0.0", 8],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
] as const) {
  PROXIES.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::1", 128],
  ["fe80::", 10],
  ["fc00::", 7],
] as const) {
  PROXIES.addSubnet(network, prefix, "ipv6");
}

// An IPv4 client of a dual-stack server arrives as ::ffff:a.b.c.d
const unmapped = (address: string): string => {
  const ipv4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address)?.[1];
  return ipv4 ?? address;
};

const isProxy = (address: string): boolean =>
  isIPv4(address)
    ? PROXIES.check(address, "ipv4")
    : isIPv6(address) && PROXIES.check(address, "ipv6");

/**
 * The address of the client of a socket, read as Express reads req.ip: from
 * the peer back through X-Forwarded-For, while the address reached is a
 * trusted proxy (NOT-06).
 */
export function clientAddress(handshake: {
  address: string;
  headers: IncomingHttpHeaders;
}): string {
  const header = handshake.headers["x-forwarded-for"];
  const forwarded = (Array.isArray(header) ? header.join(",") : (header ?? ""))
    .split(",")
    .map((hop) => hop.trim())
    .filter((hop) => hop !== "");

  let address = unmapped(handshake.address);
  while (isProxy(address)) {
    const previous = forwarded.pop();
    if (previous === undefined) break;
    address = unmapped(previous);
  }
  return address;
}
