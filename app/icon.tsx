import { ImageResponse } from "next/og";

export const size = { width: 64, height: 64 };
export const contentType = "image/png";

// Code-generated favicon (Next.js picks this up automatically over
// favicon.ico for any browser that supports it) — the same brand mark
// used everywhere else (FloatingPanel.tsx, Sidebar.tsx, AuthShell.tsx),
// rendered here via ImageResponse/satori instead of a hand-exported raster
// file, since no image-editing tool is available to produce one directly.
export default function Icon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#12211C",
          borderRadius: 14,
        }}
      >
        <svg width="44" height="44" viewBox="0 0 128 128">
          <circle cx="42" cy="64" r="26" fill="none" stroke="#F2A93B" strokeWidth="16" />
          <g stroke="#D65B4A" strokeWidth="16" strokeLinecap="round">
            <line x1="70" y1="38" x2="112" y2="90" />
            <line x1="112" y1="38" x2="70" y2="90" />
          </g>
        </svg>
      </div>
    ),
    { ...size }
  );
}
