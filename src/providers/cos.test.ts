import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeConfig, redactConfig } from "../config";
import { getCommandRegistry } from "../plugins";
import {
  MAX_R2_IMAGE_BYTES,
  resolveImageUploadConfig,
  uploadFileToCos,
  uploadFileToR2,
} from "./cos";

const tempDirs: string[] = [];
const servers: Array<ReturnType<typeof Bun.serve>> = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (servers.length > 0) {
    servers.pop()!.stop(true);
  }
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("R2 image upload provider", () => {
  test("uploadFileToR2 calls /api/v1/upload/r2 and PUTs exact bytes with signed headers", async () => {
    const dir = await makeTempDir("zzhub-r2-upload-");
    const filePath = join(dir, "demo.png");
    const imageBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
    await writeFile(filePath, imageBytes);

    const captured: {
      presignAuth: string | null;
      presignBody: unknown;
      putMethod: string | null;
      putContentType: string | null;
      putContentLength: string | null;
      putBytes: Buffer | null;
    } = {
      presignAuth: null,
      presignBody: null,
      putMethod: null,
      putContentType: null,
      putContentLength: null,
      putBytes: null,
    };

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/api/v1/upload/r2" && req.method === "POST") {
          captured.presignAuth = req.headers.get("authorization");
          captured.presignBody = await req.json();
          const key = "nezus/user-1/notes/test/20261231_abcdef123456_demo.png";
          return Response.json({
            code: 0,
            message: "ok",
            data: {
              uploadUrl: `${url.origin}/r2-put/${key}?X-Amz-Signature=deadbeef`,
              method: "PUT",
              headers: {
                "Content-Type": "image/png",
                "Content-Length": String(imageBytes.byteLength),
              },
              key,
              publicUrl: `https://img.akang.store/${key}`,
              expiresIn: 900,
            },
          });
        }
        if (url.pathname.startsWith("/r2-put/") && req.method === "PUT") {
          captured.putMethod = req.method;
          captured.putContentType = req.headers.get("content-type");
          captured.putContentLength = req.headers.get("content-length");
          captured.putBytes = Buffer.from(await req.arrayBuffer());
          return new Response(null, { status: 200 });
        }
        return new Response("not found", { status: 404 });
      },
    });
    servers.push(server);

    const result = await uploadFileToR2({
      localPath: filePath,
      folder: "/notes/test/",
      baseUrl: server.url.origin,
      pat: "pat-secret-xyz",
      publicBaseUrl: "https://img.nezus.cn",
    });

    expect(captured.presignAuth).toBe("Bearer pat-secret-xyz");
    expect(captured.presignBody).toEqual({
      filename: "demo.png",
      sizeBytes: imageBytes.byteLength,
      contentType: "image/png",
      folder: { name: "notes/test" },
    });
    expect(captured.putMethod).toBe("PUT");
    expect(captured.putContentType).toBe("image/png");
    expect(captured.putContentLength).toBe(String(imageBytes.byteLength));
    expect(captured.putBytes?.equals(imageBytes)).toBe(true);
    expect(result).toEqual({
      localPath: filePath,
      key: "nezus/user-1/notes/test/20261231_abcdef123456_demo.png",
      url: "https://img.akang.store/nezus/user-1/notes/test/20261231_abcdef123456_demo.png",
    });
  });

  test("uploadFileToCos defaults to /api/v1/upload/r2 rather than /api/v1/upload/cos", async () => {
    const dir = await makeTempDir("zzhub-r2-default-");
    const filePath = join(dir, "card.webp");
    const bytes = Buffer.from("RIFF1234WEBP");
    await writeFile(filePath, bytes);

    const seenPaths: string[] = [];
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        seenPaths.push(`${req.method} ${url.pathname}`);
        if (url.pathname === "/api/v1/upload/r2" && req.method === "POST") {
          const key = "nezus/u1/uploads/card.webp";
          return Response.json({
            code: 0,
            data: {
              uploadUrl: `${url.origin}/put/${key}`,
              method: "PUT",
              headers: { "Content-Type": "image/webp", "Content-Length": String(bytes.byteLength) },
              key,
              publicUrl: `https://img.akang.store/${key}`,
            },
          });
        }
        if (url.pathname.startsWith("/put/") && req.method === "PUT") {
          return new Response(null, { status: 200 });
        }
        return new Response("unexpected endpoint", { status: 500 });
      },
    });
    servers.push(server);

    const result = await uploadFileToCos({
      localPath: filePath,
      folder: "uploads",
      baseUrl: server.url.origin,
      cosPat: "pat-123",
      publicBaseUrl: "https://img.akang.store",
    });

    expect(seenPaths).toEqual(["POST /api/v1/upload/r2", "PUT /put/nezus/u1/uploads/card.webp"]);
    expect(result.url).toBe("https://img.akang.store/nezus/u1/uploads/card.webp");
  });

  test("rejects files over 10 MB and unsupported extensions before making network requests", async () => {
    const dir = await makeTempDir("zzhub-r2-limits-");
    const oversizedPath = join(dir, "huge.png");
    await writeFile(oversizedPath, Buffer.alloc(MAX_R2_IMAGE_BYTES + 1, 1));
    const badExtPath = join(dir, "bad.bmp");
    await writeFile(badExtPath, Buffer.from("BM"));
    const emptyPath = join(dir, "empty.png");
    await writeFile(emptyPath, Buffer.alloc(0));

    let hits = 0;
    const server = Bun.serve({
      port: 0,
      fetch() {
        hits++;
        return new Response("should not be called", { status: 500 });
      },
    });
    servers.push(server);

    await expect(
      uploadFileToR2({ localPath: oversizedPath, baseUrl: server.url.origin, pat: "p" }),
    ).rejects.toThrow("10 MB");
    await expect(
      uploadFileToR2({ localPath: badExtPath, baseUrl: server.url.origin, pat: "p" }),
    ).rejects.toThrow("Unsupported image type");
    await expect(
      uploadFileToR2({ localPath: emptyPath, baseUrl: server.url.origin, pat: "p" }),
    ).rejects.toThrow("empty");
    expect(hits).toBe(0);
  });

  test("redacts presigned signature and bearer secrets from upload failure messages", async () => {
    const dir = await makeTempDir("zzhub-r2-redact-");
    const filePath = join(dir, "fail.jpg");
    await writeFile(filePath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/api/v1/upload/r2") {
          return Response.json({
            data: {
              uploadUrl: `${url.origin}/put-fail`,
              method: "PUT",
              headers: { "Content-Type": "image/jpeg", "Content-Length": "4" },
              key: "nezus/u1/fail.jpg",
              publicUrl: "https://img.akang.store/nezus/u1/fail.jpg",
            },
          });
        }
        return new Response("Denied X-Amz-Signature=supersecretvalue123 Bearer supersecretbearer", {
          status: 403,
        });
      },
    });
    servers.push(server);

    try {
      await uploadFileToR2({ localPath: filePath, baseUrl: server.url.origin, pat: "my-pat" });
      throw new Error("expected failure");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      expect(msg).toContain("HTTP 403");
      expect(msg).not.toContain("supersecretvalue123");
      expect(msg).not.toContain("supersecretbearer");
      expect(msg).toContain("[redacted]");
    }
  });

  test("resolveImageUploadConfig prefers r2 config, defaults provider to r2, and redactConfig hides r2.pat", () => {
    const cfgWithR2 = normalizeConfig({
      wx: { baseUrl: "https://app.nezus.cn" },
      cos: { pat: "old-cos-pat-1234", publicBaseUrl: "https://img.nezus.cn" },
      r2: { pat: "new-r2-pat-9876", baseUrl: "https://api.akang.store", publicBaseUrl: "https://img.akang.store" },
    });
    expect(resolveImageUploadConfig(cfgWithR2)).toEqual({
      provider: "r2",
      pat: "new-r2-pat-9876",
      baseUrl: "https://api.akang.store",
      publicBaseUrl: "https://img.akang.store",
    });

    const redacted = redactConfig(cfgWithR2);
    expect(redacted.r2?.pat).toBe("new-***76");
    expect(redacted.cos.pat).toBe("old-***34");

    const cfgCosOnly = normalizeConfig({
      wx: { baseUrl: "https://app.nezus.cn" },
      cos: { pat: "shared-pat-5678", publicBaseUrl: "https://img.akang.store" },
    });
    expect(resolveImageUploadConfig(cfgCosOnly)).toEqual({
      provider: "r2",
      pat: "shared-pat-5678",
      baseUrl: "https://app.nezus.cn",
      publicBaseUrl: "https://img.akang.store",
    });
    expect(getCommandRegistry()["r2-upload"]).toBeDefined();
  });
});
