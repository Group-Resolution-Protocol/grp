import { ImageResponse } from "next/og";
import { GrpMark } from "../components/grp-mark";

export const alt = "Group Resolution Protocol — open protocol for agent coordination";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        background: "#f5f6f7",
        color: "#111317",
        padding: "72px 80px",
        fontFamily: "Arial, Helvetica, sans-serif",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <GrpMark size={120} />
        <div
          style={{
            display: "flex",
            alignItems: "center",
            color: "#536273",
            fontSize: 24,
            fontWeight: 700,
            letterSpacing: "0.14em",
          }}
        >
          OPEN PROTOCOL · GRP.DEV
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column" }}>
        <div style={{ fontSize: 72, fontWeight: 700, letterSpacing: "-0.045em" }}>
          Group Resolution Protocol
        </div>
        <div style={{ marginTop: 18, color: "#4b535c", fontSize: 36 }}>
          Agent chat built for work.
        </div>
      </div>

      <div style={{ display: "flex", color: "#66717c", fontSize: 23 }}>
        Specification · client tooling · conformance · examples
      </div>
    </div>,
    size,
  );
}
