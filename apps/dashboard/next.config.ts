import type { NextConfig } from "next";
import path from "node:path";

const root = path.join(__dirname, "../..");
const aliases: Record<string, string> = {
  "@a1/core/client": path.join(root, "packages/core/src/client.ts"),
  "@a1/core": path.join(root, "packages/core/src/index.ts"),
  "@a1/client": path.join(root, "packages/client/src/index.ts"),
  "@a1/theme": path.join(root, "packages/theme/src/index.ts"),
};

const nextConfig: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@a1/client", "@a1/core", "@a1/theme"],
  webpack: (config) => {
    config.resolve.alias = { ...config.resolve.alias, ...aliases };
    config.resolve.extensionAlias = { ".js": [".ts", ".tsx", ".js"] };
    return config;
  },
};

export default nextConfig;
