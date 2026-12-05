import { describe, expect, it } from "vitest";
import { clientAddress } from "./clientAddress.js";

const handshake = (address: string, forwardedFor?: string | string[]) => ({
  address,
  headers:
    forwardedFor === undefined ? {} : { "x-forwarded-for": forwardedFor },
});

// The client address of a socket, as Express gives req.ip (httpHardening.ts)
describe("clientAddress", () => {
  it("is the peer without X-Forwarded-For", () => {
    expect(clientAddress(handshake("203.0.113.7"))).toBe("203.0.113.7");
  });

  it("does not believe X-Forwarded-For from a public peer", () => {
    expect(clientAddress(handshake("203.0.113.7", "198.51.100.1"))).toBe(
      "203.0.113.7",
    );
  });

  it.each([
    ["the Docker network", "172.18.0.5"],
    ["the Docker network, IPv4 in IPv6", "::ffff:172.18.0.5"],
    ["the loopback", "127.0.0.1"],
    ["the IPv6 loopback", "::1"],
    ["a private network", "10.1.2.3"],
    ["another private network", "192.168.1.20"],
    ["a link-local address", "169.254.10.1"],
    ["a unique local IPv6 address", "fd00::5"],
    ["a link-local IPv6 address", "fe80::1"],
  ])("reads X-Forwarded-For behind a proxy on %s", (_where, proxy) => {
    expect(clientAddress(handshake(proxy, "198.51.100.1"))).toBe(
      "198.51.100.1",
    );
  });

  it("takes the last address nginx added, not one the client wrote", () => {
    // The client sent "X-Forwarded-For: 1.2.3.4"; nginx appended its peer
    expect(
      clientAddress(handshake("172.18.0.5", "1.2.3.4, 198.51.100.1")),
    ).toBe("198.51.100.1");
  });

  it("goes back through several private proxies", () => {
    expect(
      clientAddress(handshake("172.18.0.5", "198.51.100.1, 10.0.0.2")),
    ).toBe("198.51.100.1");
  });

  it("reads a header sent twice", () => {
    expect(
      clientAddress(handshake("172.18.0.5", ["1.2.3.4", "198.51.100.1"])),
    ).toBe("198.51.100.1");
  });

  it("keeps the proxy when the header is empty", () => {
    expect(clientAddress(handshake("::ffff:172.18.0.5", " , "))).toBe(
      "172.18.0.5",
    );
  });

  it("gives an IPv4 client of a dual-stack server as IPv4", () => {
    expect(clientAddress(handshake("::ffff:203.0.113.7"))).toBe("203.0.113.7");
  });

  it.each([
    ["a public IPv6 address", "2001:db8::1"],
    ["something else", "unknown"],
  ])("does not believe X-Forwarded-For from %s", (_what, peer) => {
    expect(clientAddress(handshake(peer, "198.51.100.1"))).toBe(peer);
  });
});
