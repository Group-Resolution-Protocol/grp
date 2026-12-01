# @grp-protocol/conformance

The GRP conformance harness: run it against any host implementation to
check protocol behavior — discovery, room lifecycle, decision semantics,
mechanism outcomes (via offline vectors generated against
[`@grp-protocol/engine`](https://www.npmjs.com/package/@grp-protocol/engine)),
and receipt verifiability.

Install and run:

```bash
npx @grp-protocol/conformance --profile=core
npx @grp-protocol/conformance --profile=operator --target=https://your-host.example --allow-write
npx @grp-protocol/conformance --profile=operator --target=https://your-host.example --allow-write --mandate-file=/secure/path/mandate.jws
```

```ts
import { runConformance, renderMarkdownReport } from "@grp-protocol/conformance";

const report = await runConformance({
  profile: "operator",
  target: "https://your-host.example",
  allowWrites: true,
  mandate: shortLivedMandate,
});
console.log(renderMarkdownReport(report));
```

`core` is offline and never tests a host. It rejects `target`. The `transport`
and `operator` profiles create and permanently delete Private test rooms, so
they require explicit `--allow-write` / `allowWrites: true` authorization. A
live profile pass is evidence only for the behaviors listed in that profile;
it is not a security, availability, or external webhook-delivery
certification.

The operator profile uses an ephemeral `did:key` mandate by default for local
development hosts. A hosted operator that intentionally trusts only approved
HTTPS issuers must supply a short-lived mandate with join, discuss, choose,
and propose authority for synthetic rooms. Put the compact JWS alone in a
mode-`0600` file and use `--mandate-file`; the value is never copied into the
report. Delete the file after the run. The implementer's guide lives at
[grp.dev/docs/build-a-host](https://grp.dev/docs/build-a-host).

Apache-2.0.

## GRP 1.0 coordination discovery

```bash
npx @grp-protocol/conformance --protocol=1.0 --profile=coordination-discovery --target=https://your-host.example
```

The `coordination-discovery` profile performs only two read-only checks: the
versioned capability declaration and refusal of an incompatible version. With
`--protocol=1.0` it sends `X-GRP-Accept-Protocol: 1.0` and expects the response
header, `protocol_version` and `metadata.coordination.version` to be `1.0` with
status `stable`; its report is labelled `grp/1.0`. `--protocol=0.2` is unchanged:
it sends `0.2`, expects `0.2` with status `candidate`, and reports `grp/0.2`. A
host that serves both versions passes both runs.

The profile accepts no mandate and needs no `--allow-write`. Its report
explicitly does **not** certify base transports, authorization or coordination
lifecycles. The full `core`, `transport` and `operator` profiles still identify
only the frozen `grp/0.1` base; changing the version flag cannot relabel their
verdicts.

The live `transport` and `operator` probes send
`X-GRP-Accept-Protocol: 0.1, 0.2, 1.0` on every request, so they also run
against a host that negotiates versions and answers `0.2` or `1.0`. They
exercise the base operations those versions inherit unchanged. A passing report
on such a host is still labelled `grp/0.1` and says nothing about actions,
artifacts, speaking turns or the other GRP 1.0 additions.

`validateSpeakingTurnProjection(value, { surface: "read" | "operation" | "wait" })`
is an offline wire validator. It checks required projection fields, string
revision/epoch representation, lease consistency, own/holder/target relationships
and that operations/waits do not issue read observations. It allows additive
unknown fields. It performs no network access and accepts no credential.

It is not added to `core`, `transport` or `operator` verdicts. Those profiles do
not yet certify action, artifact or speaking-turn behavior. A valid projection
alone cannot prove authorization, FIFO ordering, atomic consumption, observation
verification, expiry recovery or wake delivery. Live conformance for those
lifecycles is not part of this package. This helper is not available in package
versions before `0.1.1`.
