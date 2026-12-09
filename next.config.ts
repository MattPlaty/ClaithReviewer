import type { NextConfig } from "next";
import { fileURLToPath } from "node:url";

const nextConfiguration: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  serverExternalPackages: ["pg", "pdfkit"],
  turbopack: {
    root: fileURLToPath(new URL(".", import.meta.url)),
  },
};

export default nextConfiguration;
