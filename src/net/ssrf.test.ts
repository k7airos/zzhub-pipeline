import { afterEach, describe, expect, test } from "bun:test";
import { assertSafeRemoteUrl, fetchBoundedWithSsrfGuard, isBlockedIp } from "./ssrf";

const originalAllowPrivate = process.env.ZZHUB_ALLOW_PRIVATE_IMAGE_URLS;

afterEach(() => {
  if (originalAllowPrivate === undefined) {
    delete process.env.ZZHUB_ALLOW_PRIVATE_IMAGE_URLS;
  } else {
    process.env.ZZHUB_ALLOW_PRIVATE_IMAGE_URLS = originalAllowPrivate;
  }
});

describe("SSRF guard", () => {
  test("blocks loopback, RFC1918, link-local, CGNAT, ULA, unspecified, and IPv4-mapped IPv6", () => {
    const blocked = [
      "127.0.0.1",
      "127.255.255.254",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "100.127.255.254",
      "0.0.0.0",
      "::1",
      "::",
      "fe80::1",
      "fc00::1",
      "fd12:3456:789a::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:169.254.169.254",
    ];
    for (const ip of blocked) {
      expect(isBlockedIp(ip)).toBe(true);
    }
    expect(isBlockedIp("93.184.216.34")).toBe(false);
    expect(isBlockedIp("1.1.1.1")).toBe(false);
    expect(isBlockedIp("2606:2800:220:1:248:1893:25c8:1946")).toBe(false);
  });

  test("rejects private URLs and DNS resolutions pointing to private IPs", async () => {
    await expect(assertSafeRemoteUrl("http://127.0.0.1/img.png")).rejects.toThrow("Blocked");
    await expect(assertSafeRemoteUrl("http://localhost/img.png")).rejects.toThrow("Blocked");
    await expect(assertSafeRemoteUrl("http://169.254.169.254/latest/meta-data/")).rejects.toThrow("Blocked");
    await expect(assertSafeRemoteUrl("http://[::ffff:127.0.0.1]/img.png")).rejects.toThrow("Blocked");
    await expect(assertSafeRemoteUrl("file:///etc/passwd")).rejects.toThrow("Unsupported");

    await expect(
      assertSafeRemoteUrl("https://evil.example.com/a.png", {
        lookupImpl: async () => [{ address: "10.0.0.5", family: 4 }],
      }),
    ).rejects.toThrow("Blocked");

    const ok = await assertSafeRemoteUrl("https://cdn.example.com/a.png", {
      lookupImpl: async () => [{ address: "93.184.216.34", family: 4 }],
    });
    expect(ok.hostname).toBe("cdn.example.com");
  });

  test("allows private URLs only when explicitly opted out via option or env", async () => {
    const byOption = await assertSafeRemoteUrl("http://127.0.0.1:8080/a.png", { allowPrivate: true });
    expect(byOption.hostname).toBe("127.0.0.1");

    process.env.ZZHUB_ALLOW_PRIVATE_IMAGE_URLS = "1";
    const byEnv = await assertSafeRemoteUrl("http://127.0.0.1:8080/a.png");
    expect(byEnv.hostname).toBe("127.0.0.1");
  });

  test("fetchBoundedWithSsrfGuard rejects redirects and enforces streaming byte cap", async () => {
    const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

    await expect(
      fetchBoundedWithSsrfGuard("https://cdn.example.com/redirect.png", {
        maxBytes: 1024,
        timeoutMs: 5000,
        lookupImpl: publicLookup,
        fetchImpl: (async () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1/" } })) as unknown as typeof fetch,
      }),
    ).rejects.toThrow("Redirects are not allowed");

    let chunksRead = 0;
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksRead += 1;
        controller.enqueue(new Uint8Array(64));
        if (chunksRead >= 10) controller.close();
      },
    });
    await expect(
      fetchBoundedWithSsrfGuard("https://cdn.example.com/big.png", {
        maxBytes: 100,
        timeoutMs: 5000,
        lookupImpl: publicLookup,
        fetchImpl: (async () => new Response(oversizedStream, { status: 200, headers: { "content-type": "image/png" } })) as unknown as typeof fetch,
      }),
    ).rejects.toThrow("exceeds 100 byte limit");
    expect(chunksRead).toBeLessThan(10);

    const small = await fetchBoundedWithSsrfGuard("https://cdn.example.com/ok.png", {
      maxBytes: 1024,
      timeoutMs: 5000,
      lookupImpl: publicLookup,
      fetchImpl: (async () => new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { "content-type": "image/png; charset=binary" },
      })) as unknown as typeof fetch,
    });
    expect(small.contentType).toBe("image/png");
    expect([...small.bytes]).toEqual([1, 2, 3, 4]);
  });
});
