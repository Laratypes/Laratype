// The types a Middleware subclass may give next in handle() (H64 #524, docs/v1/http.md › What next() takes).
/// <reference path="../../../global.d.ts" />
/// <reference path="../../src/overload.d.ts" />
import { describe, expectTypeOf, test } from 'vitest'
import { Middleware } from '../../src/index'
import type { MiddlewareItem } from '../../src/index'
import type Request from '../../src/supports/Request'

const use = (_item: MiddlewareItem) => {}

/** Type-level checks only: the body is type-checked but never run. */
const typeOnly = (_fn: () => void) => {}

describe('next of Middleware.handle', () => {
  test('a subclass may type it as the value it passes', () => {
    class Value extends Middleware {
      override async handle(_request: Request, _res: Response, next: (value?: unknown) => Promise<unknown>) {
        return next(new Error('no'))
      }
    }
    class Required extends Middleware {
      override async handle(_request: Request, _res: Response, next: (value: unknown) => Promise<unknown>) {
        return next('previous')
      }
    }
    class Nothing extends Middleware {
      override async handle(_request: Request, _res: Response, next: () => Promise<unknown>) {
        return next()
      }
    }
    class Union extends Middleware {
      override async handle(_request: Request, _res: Response, next: (value?: Request | Error) => Promise<unknown>) {
        return next()
      }
    }
    use(Value)
    use(Required)
    use(Nothing)
    use(Union)
  })

  test('the forms of the 0.5 request still compile', () => {
    class Same extends Middleware {
      override async handle(request: Request, _res: Response, next: (request: Request) => Promise<unknown> | unknown) {
        return next(request)
      }
    }
    class Returns extends Middleware {
      override async handle(request: Request, _res: Response, next: (request: Request) => Promise<unknown>) {
        return next(request)
      }
    }
    class Unknown extends Middleware {
      override async handle(request: Request, _res: Response, next: (request: Request) => unknown) {
        return next(request)
      }
    }
    class Any extends Middleware {
      override async handle(request: Request, _res: Response, next: (request: Request) => any) {
        return next(request)
      }
    }
    class Responds extends Middleware {
      override async handle(request: Request, _res: Response, next: (request: Request) => Promise<Response>) {
        return next(request)
      }
    }
    class Short extends Middleware {
      override async handle() {
        return null
      }
    }
    use(Same)
    use(Returns)
    use(Unknown)
    use(Any)
    use(Responds)
    use(Short)
  })

  test('a next that takes a number or a string only is refused', () => {
    class Count extends Middleware {
      // @ts-expect-error the pipeline's next is not number-only
      override async handle(_request: Request, _res: Response, next: (value: number) => Promise<unknown>) {
        return next(1)
      }
    }
    class Optional extends Middleware {
      // @ts-expect-error the pipeline's next is not number-only
      override async handle(_request: Request, _res: Response, next: (value?: number) => Promise<unknown>) {
        return next(1)
      }
    }
    class Text extends Middleware {
      // @ts-expect-error the pipeline's next is not string-only
      override async handle(_request: Request, _res: Response, next: (value: string) => Promise<unknown>) {
        return next('x')
      }
    }
    class Not extends Middleware {
      // @ts-expect-error next is a function
      override async handle(_request: Request, _res: Response, next: number) {
        return next
      }
    }
    void Count, Optional, Text, Not
  })

  test('handle() and its next keep their result types', () => {
    typeOnly(() => {
      const middleware = new Middleware()
      const request = {} as Request
      const res = {} as Response
      expectTypeOf(middleware.handle(request, res, async (value) => value)).toEqualTypeOf<Promise<unknown>>()
      expectTypeOf(middleware.handle(request, res, (value: Request) => value)).toEqualTypeOf<Promise<unknown>>()
      expectTypeOf(middleware.handle(request, res, () => 'x')).toEqualTypeOf<Promise<unknown>>()
      // @ts-expect-error next is a function
      void middleware.handle(request, res, undefined)
      // @ts-expect-error next is a function
      void middleware.handle(request, res, null)
      // @ts-expect-error next is a function
      void middleware.handle(request, res, {})
      // @ts-expect-error next is a function
      void middleware.handle(request, res, 1)
    })
  })
})
