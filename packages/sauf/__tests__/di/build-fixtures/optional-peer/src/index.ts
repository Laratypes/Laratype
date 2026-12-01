// A value import used only as a type (#328): the transform must not turn it into a runtime import of an optional peer.
import { Strategy } from "@fixture/strategy";

export class Login {
  constructor(private strategy: Strategy, private title: string) {}
}
