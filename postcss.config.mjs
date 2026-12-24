import { fileURLToPath } from "node:url";

const legacyCompatPath = fileURLToPath(
  new URL("./scripts/postcss-legacy-compat.mjs", import.meta.url),
);

const config = {
  plugins: {
    "@tailwindcss/postcss": {},
    [legacyCompatPath]: {},
  },
};

export default config;
