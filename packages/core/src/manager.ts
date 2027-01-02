/**
 * The named drivers of a service, by the config key that names each one: `{ single: Logger, stack: Logger }`
 * (docs/v1/services.md › Driver Manager).
 */
export type DriverMap = Record<string, object>

/**
 * Shared base of the driver-based services (cache, queue, mail, storage, broadcast, log): `driver(name?)` resolves
 * the driver a config key names, builds it once and caches it per name (unless the build replaces its own factory
 * through `extend()`), and `extend()` replaces its factory.
 *
 * @example
 * class LogManager extends Manager<Record<'single' | 'stack', Logger>, 'single'> {
 *   protected override get defaultDriver() { return config('logging.default') }
 *   protected override createDriver(name: 'single' | 'stack') { ... }
 * }
 */
export abstract class Manager<
  Drivers extends DriverMap,
  Default extends keyof Drivers & string = keyof Drivers & string,
> {
  /** Drivers built so far, by name: the per-name instance cache. */
  private readonly instances = new Map<keyof Drivers & string, Drivers[keyof Drivers]>()
  /** Factories added by `extend()`, by name; they win over `createDriver()`. */
  // The parameter is not `this`, which would make a subclass not assignable to its base; `extend()` types the factory
  private readonly factories = new Map<keyof Drivers & string, (manager: any) => Drivers[keyof Drivers]>()

  /** The name `driver()` resolves when called without one: the `default` key of the service's config file. */
  protected abstract get defaultDriver(): Default

  /** Builds the driver named `name` from the service config. Throw for a name the service does not support. */
  protected abstract createDriver(name: keyof Drivers & string): Drivers[keyof Drivers]

  /**
   * The default driver, or the driver named `name`, built once and cached by name unless `extend()` replaces the
   * factory while it is built (docs/v1/services.md › Driver Manager). Two overloads, not one optional generic
   * parameter: `driver<'memory'>()` or a `name` that may be `undefined` would otherwise be typed as the named driver
   * while the call resolves the default one.
   */
  driver(): Drivers[Default]
  driver<K extends keyof Drivers & string>(name: K): Drivers[K]
  driver(name?: keyof Drivers & string): Drivers[keyof Drivers] {
    const key = name ?? this.defaultDriver
    const cached = this.instances.get(key)
    if (cached !== undefined) return cached
    const factory = this.factories.get(key)
    const driver = factory ? factory(this) : this.createDriver(key)
    // Building may call extend() for this name: its replacement wins, so the instance from the old factory is not
    // cached (docs/v1/services.md › Driver Manager). It is still returned, and the next call builds with the
    // replacement.
    if (this.factories.get(key) === factory) this.instances.set(key, driver)
    return driver
  }

  /**
   * Replaces the factory of the driver named `name`, a name the service config declares, and drops its cached
   * instance so the next `driver(name)` call uses `factory` (docs/v1/services.md › Driver Manager).
   */
  extend<K extends keyof Drivers & string>(name: K, factory: (manager: this) => Drivers[K]): this {
    this.factories.set(name, factory)
    this.instances.delete(name)
    return this
  }
}
