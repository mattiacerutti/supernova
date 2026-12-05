import {test, expect} from "bun:test";
import {fork} from "node:child_process";
import {once} from "node:events";
import {connect} from "node:net";
import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {resolve, join} from "node:path";
import {startServerProcess} from "@/process";

const entry = resolve(import.meta.dir, "../src/cli.ts");
// The server runs on Node; `bun test` is only the test runner. The source runs as `dev` runs it, through tsx.
const runtime = {execPath: "node", execArgv: ["--import", "tsx"]};

test("rejects an invalid port before startup", async () => {
  const home = await mkdtemp(join(tmpdir(), "supernova-invalid-port-"));
  const child = fork(entry, ["--port", "65536"], {
    ...runtime,
    silent: true,
    env: {...process.env, SUPERNOVA_HOME: home, PI_OFFLINE: "1"},
  });
  try {
    const [code] = await once(child, "exit");
    expect(code).toBe(1);
  } finally {
    child.kill("SIGKILL");
    await rm(home, {recursive: true, force: true});
  }
}, 30_000);

test("owned APIs bind distinct ports, report readiness, serve no UI, and release live sockets on close", async () => {
  const home = await mkdtemp(join(tmpdir(), "supernova-server-test-"));
  const first = await startServerProcess({entry, ...runtime, env: {SUPERNOVA_HOME: join(home, "first"), PI_OFFLINE: "1"}});
  let second: Awaited<ReturnType<typeof startServerProcess>> | undefined;
  try {
    second = await startServerProcess({entry, ...runtime, env: {SUPERNOVA_HOME: join(home, "second"), PI_OFFLINE: "1"}});
    expect(first.url).not.toBe(second.url);
    expect(await (await fetch(`${first.url}/health`)).json()).toEqual({ok: true});
    expect((await fetch(first.url)).status).toBe(404);
    expect((await fetch(`${first.url}/assets/missing.js`)).status).toBe(404);
    // Chord answers on /ws: a message that is not one of its frames is rejected and the socket closes.
    const probe = new WebSocket(first.url.replace("http:", "ws:") + "/ws");
    await new Promise<void>((resolve, reject) => {
      probe.onopen = () => resolve();
      probe.onerror = reject;
    });
    const probeClosed = new Promise<void>((resolve) => {
      probe.onclose = () => resolve();
    });
    probe.send("not a frame");
    await probeClosed;
    const socket = new WebSocket(first.url.replace("http:", "ws:") + "/ws");
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onerror = reject;
    });
    const closed = new Promise<void>((resolve) => {
      socket.onclose = () => resolve();
    });
    await Promise.all([first.close(), first.close(), closed]);
    expect((await fetch(`${second.url}/health`)).status).toBe(200);
  } finally {
    await Promise.all([first.close(), second?.close()]);
    await rm(home, {recursive: true, force: true});
  }
}, 30_000);

test("a local API exits when its parent's IPC channel disappears", async () => {
  const home = await mkdtemp(join(tmpdir(), "supernova-parent-test-"));
  const child = fork(entry, ["--host", "127.0.0.1", "--port", "0"], {
    ...runtime,
    silent: true,
    env: {...process.env, SUPERNOVA_HOME: home, PI_OFFLINE: "1"},
  });
  try {
    const [ready] = await once(child, "message");
    const socket = new WebSocket(`${ready.url.replace("http:", "ws:")}/ws`);
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onerror = reject;
    });
    const closed = new Promise<void>((resolve) => {
      socket.onclose = () => resolve();
    });
    const exited = once(child, "exit");
    child.disconnect();
    const [code] = await exited;
    expect(code).toBe(0);
    await closed;
  } finally {
    child.kill("SIGKILL");
    await rm(home, {recursive: true, force: true});
  }
}, 30_000);

test("an occupied explicit port fails without disturbing its owner", async () => {
  const home = await mkdtemp(join(tmpdir(), "supernova-port-test-"));
  const owner = await startServerProcess({entry, ...runtime, env: {...process.env, SUPERNOVA_HOME: join(home, "owner"), PI_OFFLINE: "1"}});
  try {
    const env = {...process.env, SUPERNOVA_HOME: join(home, "other"), PI_OFFLINE: "1"};
    const child = fork(entry, ["--host", "127.0.0.1", "--port", new URL(owner.url).port], {...runtime, env, silent: true});
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    const [code] = await once(child, "exit");
    expect(code).toBe(1);
    expect(stderr).toContain("already in use");
    expect(stderr).toContain("--port 0");
    expect((await fetch(`${owner.url}/health`)).status).toBe(200);
  } finally {
    await owner.close();
    await rm(home, {recursive: true, force: true});
  }
}, 30_000);

test("a second server on the same data root is refused without disturbing the first", async () => {
  const home = await mkdtemp(join(tmpdir(), "supernova-root-lock-test-"));
  const env = {...process.env, SUPERNOVA_HOME: home, PI_OFFLINE: "1"};
  const owner = await startServerProcess({entry, ...runtime, env});
  try {
    const child = fork(entry, ["--host", "127.0.0.1", "--port", "0"], {...runtime, env, silent: true});
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    const [code] = await once(child, "exit");
    expect(code).toBe(1);
    expect(stderr).toContain(`Another Supernova server is using ${home}`);
    expect((await fetch(`${owner.url}/health`)).status).toBe(200);
  } finally {
    await owner.close();
  }
  // Released at close, so the next server starts.
  const next = await startServerProcess({entry, ...runtime, env});
  await next.close();
  await rm(home, {recursive: true, force: true});
}, 30_000);

test("an invalid settings.json stops the start, naming the file and the key", async () => {
  const home = await mkdtemp(join(tmpdir(), "supernova-invalid-settings-"));
  await writeFile(join(home, "settings.json"), JSON.stringify({compaction: true}));
  const child = fork(entry, ["--host", "127.0.0.1", "--port", "0"], {...runtime, silent: true, env: {...process.env, SUPERNOVA_HOME: home, PI_OFFLINE: "1"}});
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  try {
    const [code] = await once(child, "exit");
    expect(code).toBe(1);
    expect(stderr).toContain("Invalid settings: compaction");
  } finally {
    child.kill("SIGKILL");
    await rm(home, {recursive: true, force: true});
  }
}, 30_000);

test("a server started after its predecessor was killed takes over its data root", async () => {
  const home = await mkdtemp(join(tmpdir(), "supernova-root-crash-test-"));
  const env = {...process.env, SUPERNOVA_HOME: home, PI_OFFLINE: "1"};
  const child = fork(entry, ["--host", "127.0.0.1", "--port", "0"], {...runtime, env, silent: true});
  try {
    await once(child, "message");
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;
    const next = await startServerProcess({entry, ...runtime, env});
    await next.close();
  } finally {
    child.kill("SIGKILL");
    await rm(home, {recursive: true, force: true});
  }
}, 30_000);

test("routes terminal byte channels beside /ws and refuses an upgrade without a valid token", async () => {
  const home = await mkdtemp(join(tmpdir(), "supernova-terminal-socket-test-"));
  const server = await startServerProcess({entry, ...runtime, env: {SUPERNOVA_HOME: home, PI_OFFLINE: "1"}});
  // Raw HTTP: a WebSocket client reports a refused upgrade without its status.
  const upgradeStatus = (path: string) =>
    new Promise<string>((resolve, reject) => {
      const {port} = new URL(server.url);
      const socket = connect(Number(port), "127.0.0.1", () =>
        socket.write(
          `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`
        )
      );
      socket.once("data", (chunk) => {
        resolve(String(chunk).split("\r\n")[0]!);
        socket.destroy();
      });
      socket.once("error", reject);
    });
  try {
    expect(await upgradeStatus("/ws")).toBe("HTTP/1.1 101 Switching Protocols");
    expect(await upgradeStatus("/terminal?token=forged")).toBe("HTTP/1.1 403 Forbidden");
    expect(await upgradeStatus("/terminal")).toBe("HTTP/1.1 403 Forbidden");
    expect(await upgradeStatus("/elsewhere")).toBe("HTTP/1.1 400 Bad Request");
  } finally {
    await server.close();
    await rm(home, {recursive: true, force: true});
  }
}, 30_000);
