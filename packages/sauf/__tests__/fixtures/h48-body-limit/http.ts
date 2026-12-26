import { defineConfig } from "@laratype/core";
import type { HttpConfig } from "@laratype/http";

export default defineConfig<HttpConfig>({
  bodyLimit: {
    json: 2_000,
  },
});
