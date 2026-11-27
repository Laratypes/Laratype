import { defineConfig } from "@laratype/core";
import type { HttpConfig } from "@laratype/http";

// Request body caps in bytes (docs/v1/http.md › Default body limit, H44 #341). These are the built-in defaults: a
// JSON or urlencoded body over 1 MiB, or a multipart body over 10 MiB, answers 413. Raise a cap for a route that
// needs a larger body; `false` disables one, and `bodyLimit: false` disables all three.
//
// `trustProxy` (docs/v1/http.md › Trusted proxy for request.ip(), H35 #320) is off by default: `request.ip()` is the
// socket peer, and X-Forwarded-For is never read. Name the proxies that append it here, e.g.
// `trustProxy: ["loopback", "10.0.0.0/8"]`, only when every one of them strips an inbound header and appends the peer
// it saw.
export default defineConfig<HttpConfig>({
  bodyLimit: {
    json: 1_048_576,
    form: 1_048_576,
    multipart: 10_485_760,
  },
  trustProxy: false,
});
