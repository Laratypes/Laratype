// Type-only: erased before Bun writes the metafile, so it never enables the DI check (#328).
import type { Container } from "@laratype/core";

export class Report {
  constructor(private title: string) {}

  holder?: Container;
}
