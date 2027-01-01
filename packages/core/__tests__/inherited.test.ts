import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { Container, __laratype_deps, depsRegistry } from '@laratype/core'
import type { DepsEntry } from '@laratype/core'

/** A class without a constructor of its own needs the metadata of the constructor it inherits. */

beforeEach(() => {
  vi.stubGlobal('__PROD__', false)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

class Clock {}

const container = () => new Container({ deps: depsRegistry })
const refused = (cls: string, parent: string, count = 1) =>
  `Cannot autowire ${cls}: its constructor takes ${count} param(s) but no dependency metadata was found. It inherits the constructor of ${parent}.`

class Unrecorded {
  constructor(readonly clock: Clock) {}
}

describe('an inherited constructor without metadata', () => {
  it('is refused, naming the class and the class that has the constructor', () => {
    class Middle extends Unrecorded {}
    class Leaf extends Middle {}
    expect(() => container().make(Leaf)).toThrow(refused('Leaf', 'Unrecorded'))
    expect(() => container().make(Middle)).toThrow(refused('Middle', 'Unrecorded'))
  })

  it('tells both ways out', () => {
    class Child extends Unrecorded {}
    expect(() => container().make(Child)).toThrow(/bind it with a factory.*Or give Child its own constructor that calls super\(\.\.\.\) with the values it wants\./)
  })

  it('is built when the subclass has its own constructor that calls super', () => {
    class Own extends Unrecorded {
      constructor() { super(new Clock()) }
    }
    class Bare extends Unrecorded {
      // @ts-expect-error the values it wants
      constructor() { super() }
    }
    class AfterField extends Unrecorded {
      label = 'a'
      constructor() { super(new Clock()) }
    }
    class Below extends AfterField {}
    expect(container().make(Own).clock).toBeInstanceOf(Clock)
    expect(container().make(Bare)).toBeInstanceOf(Bare)
    expect(container().make(Below).clock).toBeInstanceOf(Clock)
  })

  it('is refused through a constructor that only passes its arguments on', () => {
    class Rest extends Unrecorded {
      constructor(...args: [Clock]) { super(...args) }
    }
    const mixin = <T extends new (...args: any[]) => object>(Base: T) => class Mixed extends Base {}
    expect(() => container().make(Rest)).toThrow(refused('Rest', 'Unrecorded'))
    expect(() => container().make(mixin(Unrecorded))).toThrow(refused('Mixed', 'Unrecorded'))
  })

  // What tsc and SWC write for a class with fields, and super(...) text that is not this class's call
  it.each([
    'class Child extends Parent { constructor() { super(...arguments); this.a = 1 } }',
    'class Child extends Parent { constructor(...args) { super(...args), this.a = 1 } }',
    'class Child extends Parent { a = "super(1)"; /* super(2) */ b() { return class extends Parent { constructor() { super(3) } } } }',
    'class Child extends Parent { a() { return super.valueOf() } b = /super(4)/ }',
  ])('is refused for %s', (source) => {
    const Child = new Function('Parent', `return ${source}`)(Unrecorded) as new () => object
    expect(() => container().make(Child)).toThrow(refused('Child', 'Unrecorded'))
  })

  it('is refused for a parent whose parameters all have defaults, as that parent is', () => {
    class Defaults {
      constructor(options = {}) { void options }
    }
    class Child extends Defaults {}
    expect(() => container().make(Defaults)).toThrow('Cannot autowire Defaults')
    expect(() => container().make(Child)).toThrow(refused('Child', 'Defaults'))
  })

  it('is refused when an ancestor further up has metadata', () => {
    class Recorded {
      constructor() {}
    }
    __laratype_deps(Recorded, [], { params: [] })
    class Longer extends Recorded {
      constructor(readonly clock: Clock) { super() }
    }
    class Child extends Longer {}
    expect(() => container().make(Child)).toThrow(refused('Child', 'Longer'))
  })

  it('is refused for a lookup that does not inherit', () => {
    class Child extends Unrecorded {}
    const map = new Map<Function, DepsEntry>([[Unrecorded, { slots: [() => Clock] }]])
    expect(() => new Container({ deps: map }).make(Child)).toThrow(refused('Child', 'Unrecorded'))
  })

  it('is injected when the parent has metadata', () => {
    class Recorded {
      constructor(readonly clock: Clock) {}
    }
    __laratype_deps(Recorded, [() => Clock], { params: ['clock'] })
    class Child extends Recorded {}
    expect(container().make(Child).clock).toBeInstanceOf(Clock)
  })

  it.each([
    ['EventEmitter', EventEmitter],
    ['a Node stream', Readable],
    ['Error', Error],
    ['Map', Map],
    ['Array', Array],
    ['a class without parameters', Clock],
  ] as const)('builds a class whose parent is %s', (_, Parent: new () => object) => {
    class Child extends Parent {}
    expect(container().make(Child)).toBeInstanceOf(Child)
  })
})
