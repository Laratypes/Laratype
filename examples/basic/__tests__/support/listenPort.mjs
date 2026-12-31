// Test-only preload: the built node adapter listens on its default port (PORT is #130), so send it to a free one.
import { Server } from "node:net";

const listen = Server.prototype.listen;
Server.prototype.listen = function (port, ...rest) {
  return listen.call(this, port === 3000 ? Number(process.env.LISTEN_PORT) : port, ...rest);
};
