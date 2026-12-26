// Type tests for the per-route body limit option (H48 #382, docs/v1/http.md › Default body limit › Per-route body
// limit): run by `bunx vitest run --project types`.
/// <reference path="../../../global.d.ts" />
/// <reference path="../../src/overload.d.ts" />
import { describe, expectTypeOf, test } from 'vitest'
import { defineApi, defineContract, endpoint } from '@laratype/contract'
import { Controller, Middleware, Route, defineInterceptor } from '../../src/index'
import type { ContractRouteOptions, EndpointRouteBuilder, ResolvedBodyLimit, RouteBodyLimit, RouteEntry } from '../../src/index'

const posts = defineContract()({ store: endpoint.post('/') })
const appApi = defineApi({ posts: { contract: posts, path: '/api/posts', scopes: [] } })

class PostController extends Controller {
  store() {}
}
class Audit extends Middleware {}
const generic = defineInterceptor((_ctx, next) => next())

/** Type-level checks only: the body is type-checked but never run. */
const typeOnly = (_fn: () => void) => {}

describe('the per-route body limit types', () => {
  test('RouteBodyLimit and ResolvedBodyLimit have the documented shape', () => {
    expectTypeOf<RouteBodyLimit>().toEqualTypeOf<{
      readonly json?: number
      readonly form?: number
      readonly multipart?: number
    }>()
    expectTypeOf<ResolvedBodyLimit>().toEqualTypeOf<{
      readonly json: number | false
      readonly form: number | false
      readonly multipart: number | false
    }>()
    expectTypeOf<ContractRouteOptions<typeof posts>['bodyLimit']>().toEqualTypeOf<RouteBodyLimit | undefined>()
    expectTypeOf<RouteEntry['bodyLimit']>().toEqualTypeOf<ResolvedBodyLimit | undefined>()
  })

  test('r.contract() accepts a partial per-kind map and refuses every other shape', () => {
    typeOnly(() => {
      Route.api(appApi, (r) => [r.contract(posts, PostController, { bodyLimit: { json: 1_024, form: 2_048, multipart: 4_096 } })])
      Route.api(appApi, (r) => [r.contract(posts, PostController, { bodyLimit: {} })])
      Route.api(appApi, (r) => [r.contract(posts, PostController, { bodyLimit: { form: 2_048 } })])
      // @ts-expect-error there is no bare-number form
      Route.api(appApi, (r) => [r.contract(posts, PostController, { bodyLimit: 1_024 })])
      // @ts-expect-error a per-route false is refused
      Route.api(appApi, (r) => [r.contract(posts, PostController, { bodyLimit: { json: false } })])
      // @ts-expect-error a whole-map false is refused
      Route.api(appApi, (r) => [r.contract(posts, PostController, { bodyLimit: false })])
      // @ts-expect-error an unknown key is refused
      Route.api(appApi, (r) => [r.contract(posts, PostController, { bodyLimit: { max: 1_024 } })])
      // @ts-expect-error a string value is refused
      Route.api(appApi, (r) => [r.contract(posts, PostController, { bodyLimit: { json: '1mb' } })])
      // @ts-expect-error a null value is refused
      Route.api(appApi, (r) => [r.contract(posts, PostController, { bodyLimit: { json: null } })])
    })
  })

  test('EndpointRouteBuilder.bodyLimit() is chainable with middleware/withoutMiddleware/interceptor in any order', () => {
    typeOnly(() => {
      Route.api(appApi, (r) => [
        r.contract(posts, PostController, {
          endpoints: {
            store: (er) => er.bodyLimit({ json: 1_024 }).middleware(Audit).withoutMiddleware(Audit),
          },
        }),
      ])
      Route.api(appApi, (r) => [
        r.contract(posts, PostController, {
          endpoints: {
            store: (er) => er.middleware(Audit).bodyLimit({ form: 10 }).interceptor(generic),
          },
        }),
      ])
      Route.api(appApi, (r) => [
        r.contract(posts, PostController, {
          endpoints: {
            store: (er) => er.interceptor(generic).withoutMiddleware(Audit).bodyLimit({ multipart: 10 }),
          },
        }),
      ])
      expectTypeOf<Parameters<EndpointRouteBuilder['bodyLimit']>>().toEqualTypeOf<[RouteBodyLimit]>()
      expectTypeOf<ReturnType<EndpointRouteBuilder['bodyLimit']>>().toEqualTypeOf<EndpointRouteBuilder>()
    })
  })

  test('EndpointRouteBuilder.bodyLimit() refuses a bare number, false and unknown keys', () => {
    typeOnly(() => {
      // @ts-expect-error there is no bare-number form
      Route.api(appApi, (r) => [r.contract(posts, PostController, { endpoints: { store: (er) => er.bodyLimit(1_024) } })])
      // @ts-expect-error a per-route false is refused
      Route.api(appApi, (r) => [r.contract(posts, PostController, { endpoints: { store: (er) => er.bodyLimit({ json: false }) } })])
      // @ts-expect-error a whole-map false is refused
      Route.api(appApi, (r) => [r.contract(posts, PostController, { endpoints: { store: (er) => er.bodyLimit(false) } })])
      // @ts-expect-error an unknown key is refused
      Route.api(appApi, (r) => [r.contract(posts, PostController, { endpoints: { store: (er) => er.bodyLimit({ max: 10 }) } })])
    })
  })
})
