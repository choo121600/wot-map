import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "export",
  // Set by the Pages workflow from actions/configure-pages, e.g. "/wot-map"; empty for a root or custom domain
  basePath: process.env.PAGES_BASE_PATH ?? "",
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
