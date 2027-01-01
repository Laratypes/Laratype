import { describe, expectTypeOf, it } from 'vitest'
import { Manager } from '@laratype/core'

interface Driver {
  readonly name: string
}

interface MemoryDriver extends Driver {
  readonly lines: string[]
}

class TestManager extends Manager<{ single: Driver; memory: MemoryDriver }, 'single'> {
  protected override get defaultDriver(): 'single' {
    return 'single'
  }

  protected override createDriver(name: 'single' | 'memory'): Driver | MemoryDriver {
    return name === 'single' ? { name } : { name, lines: [] }
  }
}

/** Type-level checks only: the body is type-checked but never run. */
const typeOnly = (_fn: () => void) => {}

describe('Manager types', () => {
  const manager = new TestManager()

  it('types driver() by the default driver and driver(name) by the name', () => {
    expectTypeOf(manager.driver()).toEqualTypeOf<Driver>()
    expectTypeOf(manager.driver('single')).toEqualTypeOf<Driver>()
    expectTypeOf(manager.driver('memory')).toEqualTypeOf<MemoryDriver>()
  })

  it('rejects a driver name the manager does not declare', () => {
    typeOnly(() => {
      // @ts-expect-error "nope" is not a driver name of this manager
      manager.driver('nope')
    })
  })

  it('never types the default driver as a named one', () => {
    typeOnly(() => {
      // @ts-expect-error driver() resolves the default driver, so an explicit name type is refused
      manager.driver<'memory'>()
      const maybe = undefined as 'memory' | undefined
      // @ts-expect-error a name that may be undefined could resolve the default driver
      manager.driver(maybe)
    })
  })

  it('requires the Drivers map, so a manager cannot omit it', () => {
    typeOnly(() => {
      // @ts-expect-error Manager requires its Drivers map; a manager without one would accept any name
      type Bare = Manager
    })
  })

  it('extend() takes a factory of that driver and returns the manager', () => {
    typeOnly(() => {
      expectTypeOf(manager.extend('memory', () => ({ name: 'memory', lines: [] }))).toEqualTypeOf<TestManager>()
      manager.extend('memory', (m) => {
        expectTypeOf(m).toEqualTypeOf<TestManager>()
        return { name: 'memory', lines: [] }
      })
      // @ts-expect-error the factory must build that driver's type
      manager.extend('memory', () => ({ name: 'memory' }))
      // @ts-expect-error extend() only takes a driver name the manager declares
      manager.extend('nope', () => ({ name: 'nope' }))
    })
  })
})

describe('a Manager subclass of a Manager subclass', () => {
  class ExtendedManager extends TestManager {
    readonly extra = 1
  }

  it('is assignable to its base class', () => {
    expectTypeOf<ExtendedManager>().toExtend<TestManager>()
    expectTypeOf(new ExtendedManager()).toExtend<Manager<{ single: Driver; memory: MemoryDriver }, 'single'>>()
    const base: TestManager = new ExtendedManager()
    void base
  })

  it('still types the factory of extend() with the subclass', () => {
    typeOnly(() => {
      new ExtendedManager().extend('single', (manager) => {
        expectTypeOf(manager).toEqualTypeOf<ExtendedManager>()
        return { name: 'x' }
      })
      // @ts-expect-error the factory must build the driver of the name
      new ExtendedManager().extend('memory', () => ({ name: 'x' }))
    })
  })

  it('refuses what is not the manager', () => {
    class OtherManager extends Manager<{ single: number & object }> {
      protected override get defaultDriver(): 'single' {
        return 'single'
      }
      protected override createDriver(): number & object {
        return 1 as number & object
      }
    }
    // @ts-expect-error other drivers
    const other: TestManager = new OtherManager()
    // @ts-expect-error an empty object
    const empty: TestManager = {}
    // @ts-expect-error a primitive
    const primitive: TestManager = 1
    // @ts-expect-error null
    const nothing: TestManager = null
    void other, empty, primitive, nothing
  })
})
