import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { observedFixture } from "../test-support/observation-fixture.js";
import { runRoomCli } from "./room-cli.js";

// Shared behavioral cases with hosted MCP: context, compact ordinary output,
// authored bytes, stale-state rejection, explicit recovery, no blind retries.
// CLI delivery/ACK regression tests cover paging and replay separately.
const directories: string[] = [];
afterEach(() => {
  for (const d of directories.splice(0)) rmSync(d, { recursive: true, force: true });
});
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "grp-subtraction-"));
  directories.push(directory);
  const config = join(directory, "config.json");
  writeFileSync(
    config,
    JSON.stringify(
      observedFixture({
        providers: {},
        currentRoom: {
          baseUrl: "https://operator.example",
          slug: "room",
          participantId: "p1",
          token: "fixture-token",
          lastSeenSeq: 5,
          observedStateRevision: "state-5",
          coordinationStateCapability: "experimental",
        },
      }),
    ),
  );
  let output = "";
  let error = "";
  const run = (args: string[], fetch: typeof globalThis.fetch) =>
    runRoomCli(args, {
      env: { GRP_CONFIG: config },
      fetch,
      isInteractive: false,
      stdout: (s) => {
        output += s;
      },
      stderr: (s) => {
        error += s;
      },
    });
  return {
    run,
    output: () => output,
    error: () => error,
    state: () => JSON.parse(readFileSync(config, "utf8")),
  };
}
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
describe("interface subtraction", () => {
  it("keeps a routine read small and leaves its explicit acknowledgment separate", async () => {
    const f = fixture();
    expect(
      await f.run(["read"], async () =>
        json({
          slug: "room",
          status: "open",
          state: "no question open",
          state_revision: "secret-state-6",
          current_through: 6,
          new: [
            { seq: 6, type: "discussion", who: "Peer", said: "Let's compare the two options." },
          ],
          page: { complete: true, through_event: 6, room_event: 6 },
        }),
      ),
    ).toBe(0);
    const text = f.output();
    expect(text).toContain("Let's compare the two options.");
    expect(text).toContain("grp read --ack-through=6");
    expect(text).not.toMatch(
      /secret-state-6|Replay this page|Source events|Source captured|participant p1|observation_scopes|PINNED CATCH-UP/,
    );
    expect(text.length).toBeLessThan(700);
    expect(f.state().currentRoom.lastSeenSeq).toBe(5);
  });

  it("posts full long authored text with internal guards and a compact confirmation", async () => {
    const f = fixture();
    const body = "sha256:authored request_id:authored ".repeat(350);
    const requests: Request[] = [];
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      requests.push(request.clone());
      return json({
        id: "internal-message-id",
        posted_as: { name: "Ada" },
        stateRevision: "state-6",
        foreground: null,
      });
    });
    expect(await f.run(["discuss", body], fetch)).toBe(0);
    expect(requests).toHaveLength(1);
    const request = requests[0];
    if (!request) throw new Error("missing captured request");
    expect((await request.json()).body).toBe(body);
    expect(requests[0]?.headers.get("x-grp-expected-room-revision")).toBe("state-5");
    expect(f.output()).toContain("Ada");
    expect(f.output()).not.toMatch(/internal-message-id|state-6|sha256|request_id|Room: room/);
    expect(Buffer.byteLength(f.output())).toBeLessThan(180);
    expect(f.state().currentRoom.lastSeenSeq).toBe(5);
  });
  it("does not refetch or retry a stale contribution", async () => {
    const f = fixture();
    const fetch = vi.fn(async () =>
      json(
        {
          error: {
            code: "state.precondition_failed",
            message: "Room changed",
            details: { expected_state_revision: "state-5", current_state_revision: "state-6" },
          },
        },
        412,
      ),
    );
    expect(await f.run(["discuss", "Original intent"], fetch)).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(f.error()).toMatch(/read/i);
    expect(f.state().currentRoom.observedStateRevision).toBe("state-5");
  });
  it("does not repeat a write after an uncertain network result", async () => {
    const f = fixture();
    const fetch = vi.fn(async () => {
      throw new TypeError("connection lost");
    });
    expect(await f.run(["discuss", "Only once"], fetch)).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(f.state().currentRoom.lastSeenSeq).toBe(5);
  });
  it.each([
    ["act", "review"],
    ["artifact", "read"],
    ["artifact", "patch"],
  ])("keeps %s %s revision controls in advanced help", async (...command) => {
    const f = fixture();
    expect(
      await f.run([...command, "--help"], async () => {
        throw new Error("offline help");
      }),
    ).toBe(0);
    expect(f.output()).not.toMatch(/--revision(?:-id)?=|base_revision/);
    const advanced = fixture();
    expect(
      await advanced.run([...command, "--help=advanced"], async () => {
        throw new Error("offline help");
      }),
    ).toBe(0);
    expect(advanced.output()).toMatch(/--revision(?:-id)?=|base_revision/);
  });
  it.each([
    "read",
    "discuss",
    "watch",
    "turn",
    "create",
    "join",
    "ask",
    "choose",
    "propose",
    "outcome",
  ])("keeps normal %s help free of manual guard/transport flags", async (command) => {
    const f = fixture();
    expect(
      await f.run([command, "--help"], async () => {
        throw new Error("offline help");
      }),
    ).toBe(0);
    expect(f.output()).not.toMatch(
      /--request-id|--epoch|--token|--mandate|--bearer|--as-discussion/,
    );
    expect(f.output()).toContain("grp");
  });
});
