import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async redirects() {
    return [
      // fourthandlong.gg and www.4thandlong.gg are secondary domains;
      // 4thandlong.gg (apex, no www) is the canonical primary.
      {
        source: "/:path*",
        has: [{ type: "host", value: "fourthandlong.gg" }],
        destination: "https://4thandlong.gg/:path*",
        permanent: true,
      },
      {
        source: "/:path*",
        has: [{ type: "host", value: "www.fourthandlong.gg" }],
        destination: "https://4thandlong.gg/:path*",
        permanent: true,
      },
      {
        source: "/:path*",
        has: [{ type: "host", value: "www.4thandlong.gg" }],
        destination: "https://4thandlong.gg/:path*",
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
