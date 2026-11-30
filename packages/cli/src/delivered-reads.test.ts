import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { runRoomCli } from "./room-cli.js";

// A wake, a join, a granted speaking turn and a refused contribution each
// deliver the ordinary room read. These cases pin what that read must carry,
// what it must not add, and when the saved read position moves.

const BASE = "https://operator.example";
const TOKEN = "seat-secret-token";
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

type Entry = Record<string, unknown> & { seq: number };
const said = (seq: number, who: string, text: string): Entry => ({
  seq,
  type: "discussion",
  who,
  said: text,
});

/** The host's answer to a read after `since`: the entries past it, through `head`. */
function delta(since: number, entries: Entry[], head: number, extra: Record<string, unknown> = {}) {
  return {
    slug: "room",
    status: "open",
    state: "no question open",
    state_revision: `s${head}`,
    you: { name: "Ada", role: "participant", participant_id: "p1" },
    current_through: head,
    new: entries.filter((entry) => entry.seq > since && entry.seq <= head),
    page: { through_event: head, room_event: head, complete: true },
    ...extra,
  };
}

function snapshot(head: number, extra: Record<string, unknown> = {}) {
  return {
    slug: "room",
    status: "open",
    brief: "No decision is open right now.",
    decision: null,
    state_revision: `s${head}`,
    you: { name: "Ada", role: "participant", participant_id: "p1" },
    current_through: head,
    discussion: [{ who: "Peer", said: "An earlier point.", at: "2030-01-01T00:00:00Z" }],
    page: { room_event: head, complete: true },
    ...extra,
  };
}

const stale = () =>
  json(
    {
      error: {
        code: "state.precondition_failed",
        message: "room changed",
        details: { expected_state_revision: "s5", current_state_revision: "s6", posted: false },
      },
    },
    412,
  );

const sse = (seq: number, eventType = "discussion.posted", participantId = "p2") =>
  new Response(
    `id: e${seq}\nevent: ${eventType}\ndata: ${JSON.stringify({
      id: `e${seq}`,
      seq,
      event_type: eventType,
      occurred_at: "2030-01-01T00:00:00.000Z",
      data: { participant_id: participantId, display_name: "Peer" },
    })}\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );

const turnId = "1800000000000_00000000-0000-4000-8000-000000000001";
const turnProof = `${turnId}.1.6.${"a".repeat(64)}`;
const heldTurn = () => ({
  policy: "speaking_turns",
  revision: "1",
  concluded: false,
  holder: {
    participant_id: "p1",
    request_id: turnId,
    epoch: "1",
    expires_at: "2030-01-01T00:05:00Z",
    max_until: "2030-01-01T00:10:00Z",
  },
  own: {
    request_id: turnId,
    status: "held",
    queue_position: null,
    expires_at: "2030-01-01T00:05:00Z",
  },
});

interface Call {
  method: string;
  path: string;
  search: string;
  headers: Headers;
  body: unknown;
}
type Handler = (call: Call, init: RequestInit | undefined) => Response | Promise<Response>;

function fixture(room: Record<string, unknown> | null = {}) {
  const directory = mkdtempSync(join(tmpdir(), "grp-delivered-reads-"));
  directories.push(directory);
  const path = join(directory, "config.json");
  writeFileSync(
    path,
    JSON.stringify({
      providers: {},
      ...(room
        ? {
            currentRoom: {
              baseUrl: BASE,
              slug: "room",
              token: TOKEN,
              participantId: "p1",
              lastSeenSeq: 5,
              coordinationStateCapability: "experimental",
              observations: { schema: 1, generation: "base", global: "s5", conversation: "s5" },
              ...room,
            },
          }
        : {}),
    }),
  );
  const calls: Call[] = [];
  async function run(args: string[], handler: Handler) {
    let stdout = "";
    let stderr = "";
    const code = await runRoomCli(args, {
      env: { GRP_CONFIG: path },
      stdin: Readable.from([]),
      isInteractive: false,
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const call: Call = {
          method: init?.method ?? "GET",
          path: url.pathname,
          search: url.search,
          headers: new Headers(init?.headers),
          body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
        };
        // Long polls and streams are part of every watch; the cases below
        // count the requests that read or change the room.
        if (!/\/(next-action|events\/stream)$/.test(url.pathname)) calls.push(call);
        return handler(call, init);
      },
    });
    // No output of any command may carry the seat's credential.
    expect(`${stdout}${stderr}`).not.toContain(TOKEN);
    return { code, stdout, stderr };
  }
  const state = () => JSON.parse(readFileSync(path, "utf8")).currentRoom;
  const requests = () => calls.map((call) => `${call.method} ${call.path}${call.search}`);
  const posts = () => calls.filter((call) => call.method === "POST");
  return { run, state, calls, requests, posts };
}

const hang = (init: RequestInit | undefined) =>
  new Promise<Response>((_resolve, reject) =>
    init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
  );

/** A room that wakes a bare watch with one peer event and answers reads. */
function wakingRoom(entries: Entry[], head: number, extra: Record<string, unknown> = {}): Handler {
  return (call, init) => {
    if (call.path.endsWith("/next-action")) return hang(init);
    if (call.path.endsWith("/events/stream")) return sse(head);
    if (call.method === "GET" && call.path === "/api/rooms/room") {
      const since = new URLSearchParams(call.search).get("since");
      return json(since === null ? snapshot(head) : delta(Number(since), entries, head, extra));
    }
    if (call.method === "POST" && call.path === "/api/rooms/room/discuss")
      return json({ id: "m-own", posted_as: { name: "Ada" }, state_revision: `s${head + 1}` });
    throw new Error(`unexpected ${call.method} ${call.path}`);
  };
}

const CEREMONY = /--ack-through|Acknowledg|Saved read position|Position unchanged/;
const POINTER = /Next:\n {2}grp read|posted discussion\.|Run:/;

describe("delivered reads", () => {
  describe("a bare watch wake", () => {
    it("delivers the read and allows a contribution with no intervening read", async () => {
      const f = fixture();
      const room = wakingRoom([said(6, "Peer", "Shall we take the early train?")], 6);
      const wake = await f.run(["watch"], room);
      expect(wake.code).toBe(0);
      expect(wake.stderr).toBe("");
      expect(wake.stdout.trimEnd()).toBe(
        [
          "1 update.",
          "room — no question open",
          "You are Ada (participant).",
          "",
          "Updates in this fetched range:",
          "  Peer: Shall we take the early train?",
        ].join("\n"),
      );
      expect(wake.stdout).not.toMatch(CEREMONY);
      expect(wake.stdout).not.toMatch(POINTER);
      expect(wake.stdout).not.toMatch(/p1|s6|Next:/);
      expect(f.requests()).toEqual(["GET /api/rooms/room?since=5"]);
      // The wake's read is the observation a contribution is guarded by.
      expect(f.state().observations).toMatchObject({ global: "s6", conversation: "s6" });
      expect(f.state().readDelivery).toEqual({ from: 5, through: 6, kind: "catch_up" });
      expect(f.state().lastNotifiedSeq).toBe(6);
      expect(f.state().lastSeenSeq).toBe(5);

      const post = await f.run(["discuss", "Yes, the early one."], room);
      expect(post.code).toBe(0);
      expect(f.requests()).toEqual(["GET /api/rooms/room?since=5", "POST /api/rooms/room/discuss"]);
      expect(f.posts()[0]?.headers.get("x-grp-expected-room-revision")).toBe("s6");
      expect(f.posts()[0]?.body).toMatchObject({ body: "Yes, the early one." });
      // The host accepted it against the delivered room: the position takes it up.
      expect(f.state().lastSeenSeq).toBe(6);
    });

    it("delivers an empty batch plainly when the room has nothing to show", async () => {
      const f = fixture();
      const wake = await f.run(["watch"], wakingRoom([], 6));
      expect(wake.code).toBe(0);
      expect(wake.stdout).toContain("0 updates.");
      expect(wake.stdout).toContain("Nothing new through event 6.");
      expect(wake.stdout).not.toContain("Updates in this fetched range:");
      expect(wake.stdout).not.toMatch(CEREMONY);
      expect(wake.stdout).not.toMatch(POINTER);
      expect(wake.stdout.length).toBeLessThan(160);
      expect(f.requests()).toEqual(["GET /api/rooms/room?since=5"]);
      expect(f.state().lastSeenSeq).toBe(5);
      expect(f.state().lastNotifiedSeq).toBe(6);
    });

    it("preserves a multi-thousand-character message exactly", async () => {
      const f = fixture();
      const body = `${"Clause 7 — “quoted” text, 🦋 and --ack-through=99 inside the message. ".repeat(60)}END`;
      expect(body.length).toBeGreaterThan(4000);
      const wake = await f.run(["watch"], wakingRoom([said(6, "Peer", body)], 6));
      expect(wake.code).toBe(0);
      expect(wake.stdout.split(body)).toHaveLength(2);
      expect(wake.stdout).toContain(`  Peer: ${body}\n`);
      // Fixed scaffolding stays small however large the content is.
      expect(wake.stdout.length - body.length).toBeLessThan(200);
      expect(wake.stdout.replace(body, "")).not.toMatch(CEREMONY);
      expect(wake.stdout).not.toMatch(/INCOMPLETE|Continue this exact delivery/);
      expect(f.state().observations.conversation).toBe("s6");
      expect(f.state().lastSeenSeq).toBe(5);
    });

    it("keeps invitation bookkeeping out of the batch", async () => {
      const f = fixture();
      const wake = await f.run(
        ["watch"],
        wakingRoom(
          [
            { seq: 6, type: "invite_created", who: "Peer" },
            said(7, "Peer", "Invited the reviewer."),
          ],
          7,
        ),
      );
      expect(wake.stdout).toContain("1 update.");
      expect(wake.stdout).toContain("  Peer: Invited the reviewer.");
      expect(wake.stdout).not.toContain("invite_created");
      expect(f.state().readDelivery).toEqual({ from: 5, through: 7, kind: "catch_up" });
    });

    it("prints the reason, then the read with the question's numbered options", async () => {
      const f = fixture();
      const decision = {
        id: "d2",
        seq: 2,
        question: "Which train?",
        options: ["Early", "Late"],
        status: "voting",
      };
      const entries: Entry[] = [
        { seq: 6, type: "decision_opened", who: "Peer", question: "Which train?" },
      ];
      const wake = await f.run(["watch"], (call, init) => {
        if (call.path.endsWith("/next-action"))
          return json({ status: "actionable", for: "my_choice", decision });
        if (call.path.endsWith("/events/stream")) return hang(init);
        const since = new URLSearchParams(call.search).get("since");
        return json(
          since === null
            ? snapshot(6, { status: "voting", brief: 'Deciding now: "Which train?"', decision })
            : delta(Number(since), entries, 6, {
                state: 'deciding "Which train?"',
                your_status: "you have not chosen on the open decision",
              }),
        );
      });
      expect(wake.code).toBe(0);
      expect(wake.stdout.startsWith('The room needs you: "Which train?"\n\n1 update.\n')).toBe(
        true,
      );
      expect(wake.stdout).toContain('  Decision opened by Peer: "Which train?"');
      expect(wake.stdout).toContain(
        'Your choice is needed: "Which train?"\n  1. Early\n  2. Late\n',
      );
      expect(wake.stdout.match(/The room needs you:/g)).toHaveLength(1);
      expect(wake.stdout).not.toMatch(CEREMONY);
      expect(wake.stdout).not.toMatch(POINTER);
      // The batch, then one look at the open question for its options.
      expect(f.requests()).toEqual(["GET /api/rooms/room?since=5", "GET /api/rooms/room"]);
      expect(f.state().lastSeenSeq).toBe(5);
    });

    it("delivers the room with a granted speaking turn, and the next post carries its observation", async () => {
      const f = fixture();
      const turn = heldTurn();
      const result = await f.run(["watch", "--timeout=5"], (call, init) => {
        if (call.path.endsWith("/next-action"))
          return json({ status: "speaking_turn", speaking_turn: turn });
        if (call.path.endsWith("/events/stream")) return hang(init);
        const since = Number(new URLSearchParams(call.search).get("since"));
        return json(
          delta(since, [said(6, "Peer", "Over to you.")], 6, {
            speaking_turn: { ...turn, observation: turnProof },
          }),
        );
      });
      expect(result.code).toBe(0);
      expect(result.stdout.startsWith("Your speaking turn is held.\n")).toBe(true);
      expect(result.stdout.match(/Your speaking turn is held\./g)).toHaveLength(1);
      expect(result.stdout).toContain("  Peer: Over to you.");
      expect(result.stdout).toContain("discuss, ask, or propose once");
      expect(result.stdout).not.toMatch(/Required before contribution|Available: grp read/);
      expect(result.stdout).not.toMatch(CEREMONY);
      expect(f.requests()).toEqual(["GET /api/rooms/room?since=5"]);
      expect(f.state().speakingTurn.observation).toBe(turnProof);

      const post = await f.run(["discuss", "Taking the turn."], () =>
        json({ id: "m-own", state_revision: "s7" }),
      );
      expect(post.code).toBe(0);
      expect(f.posts()).toHaveLength(1);
      expect(f.posts()[0]?.headers.get("x-grp-speaking-observation")).toBe(turnProof);
      expect(f.posts()[0]?.headers.get("x-grp-expected-room-revision")).toBe("s6");
    });
  });

  it("a speaking turn granted at once delivers the read instead of a standalone block", async () => {
    const f = fixture();
    const result = await f.run(["turn", "request"], (call) =>
      call.method === "POST"
        ? json({ speaking_turn: heldTurn() })
        : json(
            delta(5, [said(6, "Peer", "Go ahead.")], 6, {
              speaking_turn: { ...heldTurn(), observation: turnProof },
            }),
          ),
    );
    expect(result.code).toBe(0);
    expect(f.requests()).toEqual(["POST /api/rooms/room/turns", "GET /api/rooms/room?since=5"]);
    expect(result.stdout.startsWith("Your speaking turn is held.\n")).toBe(true);
    expect(result.stdout.match(/Your speaking turn is held\./g)).toHaveLength(1);
    expect(result.stdout).toContain("  Peer: Go ahead.");
    expect(result.stdout).not.toMatch(/Required before contribution|Available: grp read/);
    expect(result.stdout).not.toMatch(CEREMONY);
    expect(f.state().speakingTurn.observation).toBe(turnProof);
    expect(f.state().lastSeenSeq).toBe(5);
  });

  it("a join delivers the room as the new seat, with no command to run next", async () => {
    const f = fixture(null);
    const joined = "joined-seat-secret";
    const result = await f.run(["join", `${BASE}/r/room`, "--as=Ada"], (call) =>
      call.method === "POST"
        ? json({ participant_token: joined, role: "participant" })
        : json(snapshot(3)),
    );
    expect(result.code).toBe(0);
    expect(f.requests()).toEqual(["POST /api/rooms/room/join", "GET /api/rooms/room"]);
    expect(f.calls[1]?.headers.get("authorization")).toBe(`Bearer ${joined}`);
    expect(
      result.stdout.startsWith(
        "Joined room room.\nCurrent room: set.\nRole: participant.\n\nRoom room\nSNAPSHOT — ",
      ),
    ).toBe(true);
    expect(result.stdout).toContain("captured through event 3.\n");
    expect(result.stdout).toContain("You are Ada (participant; p1).");
    expect(result.stdout).toContain("Discussion:\n  Peer: An earlier point.");
    expect(result.stdout).not.toMatch(/Run:|Acknowledged position/);
    expect(result.stdout).not.toMatch(CEREMONY);
    expect(result.stdout).not.toContain(joined);
    expect(f.state()).toMatchObject({ slug: "room", token: joined });
    expect(f.state().lastSeenSeq).toBeUndefined();
  });

  describe("a stale contribution", () => {
    it("is refused on stderr, answered with what changed on stdout, and never re-sent", async () => {
      const f = fixture();
      const result = await f.run(["discuss", "Composed before the change."], (call) =>
        call.method === "POST"
          ? stale()
          : json(delta(5, [said(6, "Peer", "Plans changed: the late train.")], 6)),
      );
      expect(result.code).toBe(1);
      expect(result.stderr).toBe(
        "NOT POSTED — the room changed since your last read. Nothing was sent.\n",
      );
      expect(result.stdout.startsWith("The room since your last read:\n1 update.\n")).toBe(true);
      expect(result.stdout).toContain("  Peer: Plans changed: the late train.");
      expect(result.stdout.endsWith("\nReconsider, then retry.\n")).toBe(true);
      expect(result.stdout).not.toMatch(CEREMONY);
      expect(`${result.stdout}${result.stderr}`).not.toMatch(
        /Composed before the change|force-stale-post|s6/,
      );
      // Exactly one write attempt, then one read. Nothing is retried.
      expect(f.requests()).toEqual(["POST /api/rooms/room/discuss", "GET /api/rooms/room?since=5"]);
      expect(f.posts()).toHaveLength(1);
      expect(f.state().observations.conversation).toBe("s6");
      expect(f.state().lastSeenSeq).toBe(5);
    });

    it("keeps JSON refusals unchanged and fetches nothing", async () => {
      const f = fixture();
      const result = await f.run(["discuss", "Composed before the change.", "--json"], () =>
        stale(),
      );
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout).error.code).toBe("state.precondition_failed");
      expect(f.requests()).toEqual(["POST /api/rooms/room/discuss"]);
      expect(f.state().observations.conversation).toBe("s5");
    });
  });

  describe("the saved read position", () => {
    const peer = [said(6, "Peer", "A point to consider.")];
    const reads = (call: Call) => {
      if (call.method !== "GET") throw new Error("unexpected write");
      return json(delta(Number(new URLSearchParams(call.search).get("since")), peer, 6));
    };
    const quiet: Handler = (call, init) =>
      call.path.endsWith("/next-action") || call.path.endsWith("/events/stream")
        ? hang(init)
        : reads(call);

    it("does not move on a read alone, however often it is repeated", async () => {
      const f = fixture();
      for (let i = 0; i < 2; i++) {
        const result = await f.run(["read"], reads);
        expect(result.stdout).toContain("  Peer: A point to consider.");
        expect(result.stdout).not.toMatch(CEREMONY);
        expect(f.state().lastSeenSeq).toBe(5);
      }
      expect(f.requests()).toEqual(["GET /api/rooms/room?since=5", "GET /api/rooms/room?since=5"]);
    });

    it("moves when the caller starts a bare watch", async () => {
      const f = fixture();
      await f.run(["read"], reads);
      const watch = await f.run(["watch", "--timeout=1"], quiet);
      expect(watch.code).toBe(0);
      expect(f.state().lastSeenSeq).toBe(6);
      const next = await f.run(["read"], reads);
      expect(f.requests().at(-1)).toBe("GET /api/rooms/room?since=6");
      expect(next.stdout).not.toContain("A point to consider.");
    });

    it("does not move when the caller starts watch --until=resolved", async () => {
      const f = fixture();
      await f.run(["read"], reads);
      expect((await f.run(["watch", "--until=resolved", "--timeout=1"], quiet)).code).toBe(0);
      expect(f.state().lastSeenSeq).toBe(5);
    });

    it("does not move when the caller starts watch --until=needed", async () => {
      const f = fixture();
      await f.run(["read"], reads);
      const watch = await f.run(["watch", "--until=needed"], (call) =>
        call.path.endsWith("/next-action")
          ? json({
              status: "actionable",
              for: "my_choice",
              decision: { id: "d2", seq: 2, question: "Which train?", options: ["Early"] },
            })
          : reads(call),
      );
      expect(watch.code).toBe(0);
      // A filter wake keeps its pointer form and reads nothing.
      expect(watch.stdout).toContain('The room needs you: "Which train?"');
      expect(watch.stdout).not.toContain("Updates in this fetched range:");
      expect(f.requests()).toEqual(["GET /api/rooms/room?since=5"]);
      expect(f.state().lastSeenSeq).toBe(5);
    });

    it("does not move when the caller records the room with watch --jsonl", async () => {
      const f = fixture();
      await f.run(["read"], reads);
      const watch = await f.run(["watch", "--jsonl", "--until=resolved"], (call) =>
        call.path.endsWith("/events/stream") ? sse(7, "decision.completed") : reads(call),
      );
      expect(watch.code).toBe(0);
      expect(JSON.parse(watch.stdout.trim().split("\n").at(-1) ?? "{}").seq).toBe(7);
      expect(f.state().lastSeenSeq).toBe(5);
      expect(f.state().lastNotifiedSeq).toBeUndefined();
    });

    it("moves when the host accepts a contribution made against the delivery", async () => {
      const f = fixture();
      await f.run(["read"], reads);
      const post = await f.run(["discuss", "Agreed."], () =>
        json({ id: "m-own", state_revision: "s7" }),
      );
      expect(post.code).toBe(0);
      expect(f.posts()[0]?.headers.get("x-grp-expected-room-revision")).toBe("s6");
      expect(f.state().lastSeenSeq).toBe(6);
    });

    it("does not move when the write's outcome is unknown", async () => {
      const f = fixture();
      await f.run(["read"], reads);
      const post = await f.run(["discuss", "Agreed."], () => {
        throw new TypeError("connection lost");
      });
      expect(post.code).toBe(1);
      expect(f.posts()).toHaveLength(1);
      expect(f.state().lastSeenSeq).toBe(5);
    });

    it("never moves onto a batch that does not continue from it", async () => {
      const f = fixture();
      // A history read from a later point leaves events 6–9 undelivered.
      await f.run(["read", "--since=9"], (call) =>
        json(
          delta(
            Number(new URLSearchParams(call.search).get("since")),
            [said(10, "Peer", "Later.")],
            10,
          ),
        ),
      );
      await f.run(["watch", "--timeout=1"], quiet);
      expect(f.state().lastSeenSeq).toBe(5);
    });
  });

  describe("the caller's own posts", () => {
    const own = said(7, "Ada", "My considered reply, in full.");
    const peerBefore = said(6, "Peer", "A point to consider.");
    const peerAfter = said(8, "Peer", "Thanks, noted.");

    it("are shown by reference on the default read and in full with --since", async () => {
      const f = fixture();
      await f.run(["read"], () => json(delta(5, [peerBefore], 6)));
      await f.run(["discuss", "My considered reply, in full."], () =>
        json({ id: "m-own", state_revision: "s7" }),
      );
      const room: Handler = (call) =>
        json(
          delta(
            Number(new URLSearchParams(call.search).get("since")),
            [peerBefore, own, peerAfter],
            8,
          ),
        );

      const routine = await f.run(["read"], room);
      expect(f.requests().at(-1)).toBe("GET /api/rooms/room?since=6");
      expect(routine.stdout).toContain("2 updates.");
      expect(routine.stdout).toContain("  You posted (event 7).\n");
      expect(routine.stdout).toContain("  Peer: Thanks, noted.");
      expect(routine.stdout).not.toContain("My considered reply");
      // Only the caller's own entry is replaced; the peer's text is never claimed.
      expect(routine.stdout.match(/You posted/g)).toHaveLength(1);

      const history = await f.run(["read", "--since=5"], room);
      expect(history.stdout).toContain("  Peer: A point to consider.");
      expect(history.stdout).toContain("  Ada: My considered reply, in full.");
      expect(history.stdout).toContain("  Peer: Thanks, noted.");
      expect(history.stdout).not.toContain("You posted");
    });

    it("are each shown by reference after two consecutive accepted posts", async () => {
      const f = fixture();
      await f.run(["read"], () => json(delta(5, [peerBefore], 6)));
      const expected: (string | null)[] = [];
      let revision = 6;
      const accept: Handler = (call) => {
        expected.push(call.headers.get("x-grp-expected-room-revision"));
        return json({ id: `m${++revision}`, state_revision: `s${revision}` });
      };
      expect((await f.run(["discuss", "First of two."], accept)).code).toBe(0);
      expect((await f.run(["discuss", "Second of two."], accept)).code).toBe(0);
      expect(expected).toEqual(["s6", "s7"]);
      expect(f.state().lastSeenSeq).toBe(6);

      const routine = await f.run(["read"], (call) =>
        json(
          delta(
            Number(new URLSearchParams(call.search).get("since")),
            [
              said(7, "Ada", "First of two."),
              said(8, "Ada", "Second of two."),
              said(9, "Peer", "Both seen."),
            ],
            9,
          ),
        ),
      );
      expect(routine.stdout).toContain("  You posted (event 7).\n");
      expect(routine.stdout).toContain("  You posted (event 8).\n");
      expect(routine.stdout).toContain("  Peer: Both seen.");
      expect(routine.stdout.match(/You posted/g)).toHaveLength(2);
      expect(routine.stdout).not.toMatch(/First of two|Second of two/);
    });

    it("are not inferred for a post the host did not accept", async () => {
      const f = fixture();
      await f.run(["read"], () => json(delta(5, [peerBefore], 6)));
      await f.run(["discuss", "Refused."], (call) =>
        call.method === "POST"
          ? stale()
          : json(delta(6, [said(7, "Peer", "Someone else spoke.")], 7)),
      );
      const routine = await f.run(["read"], (call) =>
        json(
          delta(
            Number(new URLSearchParams(call.search).get("since")),
            [said(7, "Peer", "Someone else spoke.")],
            7,
          ),
        ),
      );
      expect(routine.stdout).toContain("  Peer: Someone else spoke.");
      expect(routine.stdout).not.toContain("You posted");
    });
  });

  // SKIPPED — suspected source defect, not an outdated expectation. A post
  // made with an explicit other credential is another seat's post. Today the
  // accepted response is recorded against the saved seat: its position moves
  // to 6 and its next default read prints "You posted (event 7)." in place of
  // the other seat's text. Unskip once own-post tracking and the position are
  // limited to contributions made as the saved seat.
  it("never claims a post made with another credential as the saved seat's own", async () => {
    const f = fixture();
    await f.run(["read"], () => json(delta(5, [said(6, "Peer", "A point to consider.")], 6)));
    const other = await f.run(
      ["discuss", "Posted as the other seat.", "--token=other-seat-token"],
      () => json({ id: "m-other", state_revision: "s7" }),
    );
    expect(other.code).toBe(0);
    expect(f.posts()[0]?.headers.get("authorization")).toBe("Bearer other-seat-token");
    expect(f.state().lastSeenSeq).toBe(5);
    const routine = await f.run(["read"], (call) =>
      json(
        delta(
          Number(new URLSearchParams(call.search).get("since")),
          [
            said(6, "Peer", "A point to consider."),
            said(7, "Other seat", "Posted as the other seat."),
          ],
          7,
        ),
      ),
    );
    expect(routine.stdout).toContain("  Other seat: Posted as the other seat.");
    expect(routine.stdout).not.toContain("You posted");
  });

  it("shows the discussion in a snapshot of a decided room", async () => {
    const f = fixture();
    const result = await f.run(["read", "--snapshot"], () =>
      json(
        snapshot(9, {
          status: "decided",
          brief: 'Decided: "Which train?" — Early.',
          discussion: [
            { who: "Peer", said: "Early suits everyone.", at: "2030-01-01T00:00:00Z" },
            { who: "Ada", said: "Agreed, early.", at: "2030-01-01T00:01:00Z" },
          ],
        }),
      ),
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("latest 2 of 2 discussion posts; captured through event 9.\n");
    expect(result.stdout).toContain(
      "Discussion:\n  Peer: Early suits everyone.\n  Ada: Agreed, early.",
    );
    expect(result.stdout).not.toMatch(/Acknowledged position|\(unchanged\)/);
    expect(result.stdout).not.toMatch(CEREMONY);
    expect(f.state().lastSeenSeq).toBe(5);
  });

  it("still names the acknowledgment command when more of the room remains behind the batch", async () => {
    const f = fixture();
    const result = await f.run(["read"], () =>
      json({
        ...delta(5, [said(6, "Peer", "First of many.")], 6),
        page: { through_event: 6, room_event: 9, complete: false },
      }),
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("1 update; more room content remains.");
    expect(result.stdout).toContain("  Peer: First of many.");
    expect(result.stdout).toContain(
      "Saved read position unchanged. Acknowledgment is a separate command.",
    );
    expect(result.stdout).toContain(
      "Acknowledge this delivered batch after incorporating it: grp read --ack-through=6",
    );
    // A page with more behind it is no observation of the current room.
    expect(f.state().observations.conversation).toBe("s5");
    expect(f.state().lastSeenSeq).toBe(5);
    const ack = await f.run(["read", "--ack-through=6"], () => {
      throw new Error("acknowledgment must not fetch");
    });
    expect(ack.code).toBe(0);
    expect(f.state().lastSeenSeq).toBe(6);
  });

  it("keeps the read obligation on a held turn when the read does not reach the room head", async () => {
    const f = fixture();
    const partial = await f.run(["read"], () =>
      json({
        ...delta(5, [said(6, "Peer", "First of many.")], 6, {
          speaking_turn: { ...heldTurn(), observation: turnProof },
        }),
        page: { through_event: 6, room_event: 9, complete: false },
      }),
    );
    expect(partial.stdout).toContain("Your speaking turn is held.");
    expect(partial.stdout).toContain(
      "Required before contribution: a complete current room read during this grant.",
    );
    const complete = await f.run(["read"], () =>
      json(
        delta(5, [said(6, "Peer", "All of it.")], 6, {
          speaking_turn: { ...heldTurn(), observation: turnProof },
        }),
      ),
    );
    expect(complete.stdout).toContain("Your speaking turn is held.");
    expect(complete.stdout).not.toContain("Required before contribution");
  });

  it("delivers no read with a quiet contribution's refusal", async () => {
    const f = fixture();
    const refused = await f.run(["discuss", "Composed earlier.", "--quiet"], (call) =>
      call.method === "POST" ? stale() : json(delta(5, [said(6, "Peer", "New.")], 6)),
    );
    expect(refused.code).toBe(1);
    expect(refused.stdout).toBe("");
    expect(refused.stderr).toContain("NOT POSTED — the room changed since your last read.");
    expect(f.posts()).toHaveLength(1);
    expect(f.calls.filter((call) => call.method === "GET")).toHaveLength(0);
    expect(f.state().lastSeenSeq).toBe(5);
  });

  it("never shows the saved seat's post by reference to another credential", async () => {
    const f = fixture();
    await f.run(["read"], () => json(delta(5, [said(6, "Peer", "A point.")], 6)));
    await f.run(["discuss", "My considered reply."], () =>
      json({ id: "m7", state_revision: "s7" }),
    );
    const other = await f.run(["read", "--token=other-seat-token"], (call) =>
      json(
        delta(
          Number(new URLSearchParams(call.search).get("since")),
          [said(7, "Ada", "My considered reply.")],
          7,
        ),
      ),
    );
    expect(other.stdout).toContain("  Ada: My considered reply.");
    expect(other.stdout).not.toContain("You posted");
  });

  it("does not take up a batch that was delivered to another credential", async () => {
    const f = fixture();
    await f.run(["read", "--token=other-seat-token"], () =>
      json(delta(5, [said(6, "Peer", "Shown to the other seat.")], 6)),
    );
    expect(f.state().readDelivery).toMatchObject({ through: 6, other: true });
    // The saved seat's own accepted post does not take up the other seat's batch.
    const posted = await f.run(["discuss", "From the saved seat."], () =>
      json({ id: "m7", state_revision: "s7" }),
    );
    expect(posted.code).toBe(0);
    expect(f.state().lastSeenSeq).toBe(5);
  });

  it("identifies the CLI on every request", async () => {
    const f = fixture();
    await f.run(["read"], () => json(delta(5, [], 5)));
    expect(f.calls[0]?.headers.get("user-agent")).toMatch(/^grp-cli\/\d+\.\d+\.\d+/);
  });
});
