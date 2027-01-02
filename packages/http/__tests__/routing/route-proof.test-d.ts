// Type tests for the route proof at r.contract() (H2b #105): run by `bunx vitest run --project types`.
// Each failure mode checks the readable diagnosis, a property name of the proof's error type.
/// <reference path="../../../global.d.ts" />
/// <reference path="../../src/overload.d.ts" />
import { describe, expectTypeOf, test } from 'vitest'
import { z } from 'zod'
import { defineApi, defineContract, defineError, endpoint } from '@laratype/contract'
import { Controller, JsonResource, Route, redirect, response } from '../../src/index'
import type { BaseCtx, ContractRouteOptions, ControllerOf, Ctx, Result, RouteProof, VerifyController } from '../../src/index'

const Post = z.object({ id: z.number(), title: z.string() })
const PostLocked = defineError(423, 'POST_LOCKED')
const posts = defineContract()({
  index: endpoint.get('/').response(z.array(Post)),
  show: endpoint.get('/:post').response(Post).throws(PostLocked),
  destroy: endpoint.delete('/:post').auth().authorize(),
})
const appApi = defineApi({ 'users.posts': { contract: posts, path: '/api/users/:user/posts', scopes: [] } })

type Path = '/api/users/:user/posts'
type Post = z.infer<typeof Post>
class User { declare readonly id: number }
class PostModel { declare readonly id: number; declare readonly title: string }

class PostPolicy { destroy() { return true } }

class PostController extends Controller {
  index() { return [] as Post[] }
  // Only the endpoint: a subclass's show may then require bound params
  async show(ctx: Pick<Ctx<typeof posts.show>, 'endpoint'>) { return { id: Number(ctx.endpoint.def.path.length), title: 't' } }
  destroy() {}
}

// Variants of PostController replace one handler; a subclass can't, since the override would have to match
type With<H extends object> = Omit<PostController, keyof H> & H

/** The proof of `PostController`-like controllers for `posts`, with middleware extensions X, bindings B and options O. */
type Proof<I, X extends object = {}, B = {}, O = { policy: typeof PostPolicy }> = VerifyController<'users.posts', typeof posts, Path, I, X, B, O>

describe('a valid controller', () => {
  test('passes at r.contract(), by contract and by tree node', () => {
    Route.api(appApi, (r) => [r.contract(posts, PostController, { policy: PostPolicy })])
    Route.api(appApi, (r) => [r.contract(appApi.users.posts, PostController, { policy: PostPolicy })])
    expectTypeOf<Proof<PostController>>().toEqualTypeOf<unknown>()
  })

  test('a requirement the middleware provides passes (X, wired to the builder by H6 #117)', () => {
    type NeedsUser = With<{ destroy(ctx: Ctx<typeof posts.destroy, { user: User }>): void }>
    expectTypeOf<Proof<NeedsUser, { user: User }>>().toEqualTypeOf<unknown>()
  })

  test('a bound param passes (B, wired to r.bind() by H7 #118), folder params included', () => {
    class Bound extends PostController {
      async show(ctx: Ctx<typeof posts.show, { params: { post: PostModel; user: User } }>) { return ctx.params.post }
    }
    expectTypeOf<Proof<Bound, {}, { post: typeof PostModel; user: (raw: string) => Promise<User | null> }>>().toEqualTypeOf<unknown>()
  })

  test('a handler that throws a declared error passes: errors are thrown, the return check covers the response only', () => {
    class Throws extends PostController {
      async show(): Promise<Post> { throw PostLocked() }
    }
    expectTypeOf<Proof<Throws>>().toEqualTypeOf<unknown>()
  })

  test('a callable property counts as a handler (action() later)', () => {
    class Props {
      index = (): Post[] => []
      show(ctx: { params: { post: string } }) { return { id: Number(ctx.params.post), title: '' } }
      destroy() {}
    }
    expectTypeOf<Proof<Props>>().toEqualTypeOf<unknown>()
  })

  test('the route provides every path param as a string, folder params included, without bindings', () => {
    type Folder = With<{ show(ctx: Ctx<typeof posts.show, { params: { user: string } }>): Post }>
    expectTypeOf<Proof<Folder>>().toEqualTypeOf<unknown>()
    type Empty = With<{ show(ctx: Ctx<typeof posts.show, { params: {} }>): Post }>
    expectTypeOf<Proof<Empty>>().toEqualTypeOf<unknown>()
  })

  test('query and body are the output of their schemas', () => {
    const forms = defineContract()({
      search: endpoint.get('/').query(z.object({ page: z.coerce.number().default(1) })).response(z.array(Post)),
      send: endpoint.post('/:form').body(z.object({ name: z.string() })),
    })
    class Forms {
      search({ query }: Ctx<typeof forms.search>): Post[] { return query.page > 1 ? [] : [] }
      send({ params, body }: Ctx<typeof forms.send>) { void [params.form, body.name] }
    }
    expectTypeOf<VerifyController<'forms', typeof forms, '/forms', Forms>>().toEqualTypeOf<unknown>()
    type Wrong = { search(ctx: { query: { page: string } }): Post[]; send(): void }
    expectTypeOf<VerifyController<'forms', typeof forms, '/forms', Wrong>>().toHaveProperty(
      "forms.search: `query` of the ctx does not match the handler (it is the output of the endpoint's query schema)",
    )
  })

  test('a response() / redirect() value or a 0.5 JsonResource passes: the runtime takes them as is', () => {
    type Escapes = With<{ index(): ReturnType<typeof response>; show(): Promise<JsonResource>; destroy(): ReturnType<typeof redirect> }>
    expectTypeOf<Proof<Escapes>>().toEqualTypeOf<unknown>()
  })

  test('an any handler passes, and a second parameter that takes the raw path params passes', () => {
    expectTypeOf<Proof<With<{ index: any }>>>().toEqualTypeOf<unknown>()
    type Raw = With<{ show(ctx: Ctx<typeof posts.show>, params: { user: string; post: string }): Post }>
    expectTypeOf<Proof<Raw>>().toEqualTypeOf<unknown>()
  })

  test('options typed ContractRouteOptions (a policy known only as a PolicyClass) or an any policy are not checked', () => {
    const options: ContractRouteOptions<typeof posts> = { policy: PostPolicy }
    Route.api(appApi, (r) => [r.contract(posts, PostController, options)])
    // a parameter keeps the declared union, so P is PolicyClass | undefined
    const mount = (o: ContractRouteOptions<typeof posts>) => Route.api(appApi, (r) => [r.contract(posts, PostController, o)])
    void mount
    Route.api(appApi, (r) => [r.contract(posts, PostController, { policy: PostPolicy as any })])
  })

  test('a handler returns null on an endpoint without a response schema', () => {
    expectTypeOf<Proof<With<{ destroy(): null }>>>().toEqualTypeOf<unknown>()
  })

  test('a policy with before covers every .authorize() endpoint', () => {
    class Before { before() { return true } }
    expectTypeOf<Proof<PostController, {}, {}, { policy: typeof Before }>>().toEqualTypeOf<unknown>()
  })
})

describe('failure modes, by their diagnosis', () => {
  test('a missing handler', () => {
    class Partial extends Controller { index() { return [] as Post[] } show() { return { id: 1, title: '' } } }
    expectTypeOf<Proof<Partial>>().toHaveProperty('users.posts.destroy: controller has no handler for this endpoint')
    // @ts-expect-error users.posts.destroy: controller has no handler for this endpoint
    Route.api(appApi, (r) => [r.contract(posts, Partial, { policy: PostPolicy })])
  })

  test('a handler typed for another endpoint', () => {
    type Crossed = With<{ show(ctx: Ctx<typeof posts.index>): Promise<Post> }>
    expectTypeOf<Proof<Crossed>>().toHaveProperty('users.posts.show: handler ctx is typed for a different endpoint')
  })

  test('a requirement the route does not provide', () => {
    class NeedsUser extends Controller {
      index(ctx: Ctx<typeof posts.index, { user: User }>) { void ctx.user }
      show() { return { id: 1, title: '' } }
      destroy() {}
    }
    const noAuth = 'users.posts.index: handler requires `user`, route has no auth (add auth: true or a guard to the endpoint, its contract or a scope)'
    expectTypeOf<Proof<NeedsUser>>().toHaveProperty(noAuth)
    class NeedsPost extends PostController {
      async show(ctx: Ctx<typeof posts.show, { params: { post: PostModel } }>) { return ctx.params.post }
    }
    // the route provides the raw string: a model needs .bind()
    expectTypeOf<Proof<NeedsPost>>().toHaveProperty('users.posts.show: `params.post` provided by the route does not match the handler (missing .bind()?)')
    type NeedsComment = With<{ show(ctx: Ctx<typeof posts.show, { params: { comment: string } }>): Post }>
    expectTypeOf<Proof<NeedsComment>>().toHaveProperty('users.posts.show: handler requires `params.comment`, route does not provide it (add middleware / .bind())')
    expectTypeOf<RouteProof<typeof appApi, typeof posts, NeedsUser, { policy: typeof PostPolicy }>>().toHaveProperty(noAuth)
    // @ts-expect-error users.posts.index: handler requires `user`, route has no auth
    Route.api(appApi, (r) => [r.contract(posts, NeedsUser, { policy: PostPolicy })])
  })

  test("a handler's user of another type than the guard's", () => {
    class OtherUser { declare readonly name: string }
    type WrongUser = With<{ destroy(ctx: Ctx<typeof posts.destroy, { user: OtherUser }>): void }>
    expectTypeOf<Proof<WrongUser>>().toHaveProperty(
      "users.posts.destroy: `user` of the ctx does not match the guard's user type (the auth capability's guard)",
    )
  })

  test('a provided value of the wrong type', () => {
    class Other { declare readonly other: true }
    class NeedsPost extends PostController {
      async show(ctx: Ctx<typeof posts.show, { params: { post: PostModel } }>) { return ctx.params.post }
    }
    expectTypeOf<Proof<NeedsPost, {}, { post: (raw: string) => Other }>>().toHaveProperty(
      'users.posts.show: `params.post` provided by the route does not match the handler (missing .bind()?)',
    )
  })

  test('a handler ctx that no key explains (a private member)', () => {
    class Special { private secret = 1; declare readonly endpoint: typeof posts.show }
    type Private = With<{ show(req: Special): Post }>
    expectTypeOf<Proof<Private>>().toHaveProperty('users.posts.show: handler ctx does not accept what the route provides')
  })

  test('a second parameter typed as bound models (the runtime passes raw strings)', () => {
    type Models = With<{ show(ctx: Ctx<typeof posts.show>, params: { post: PostModel }): Post }>
    expectTypeOf<Proof<Models>>().toHaveProperty('users.posts.show: the second parameter gets the raw path params (strings), use .bind() and ctx')
  })

  test('without bindings an optional model param still gets the raw string', () => {
    type Optional = With<{ show(ctx: Ctx<typeof posts.show, { params: { post?: PostModel } }>): Post }>
    expectTypeOf<Proof<Optional>>().toHaveProperty('users.posts.show: `params.post` provided by the route does not match the handler (missing .bind()?)')
  })

  test('an optional or rest second parameter typed as models', () => {
    type Optional = With<{ show(ctx: Ctx<typeof posts.show>, params?: { post: PostModel }): Post }>
    expectTypeOf<Proof<Optional>>().toHaveProperty('users.posts.show: the second parameter gets the raw path params (strings), use .bind() and ctx')
    type Rest = With<{ show(ctx: Ctx<typeof posts.show>, ...rest: PostModel[]): Post }>
    expectTypeOf<Proof<Rest>>().toHaveProperty('users.posts.show: the second parameter gets the raw path params (strings), use .bind() and ctx')
  })

  test('a handler typed with the 0.5 request object is told that Route.api passes the ctx', () => {
    type Rules = With<{ show(req: { endpoint: typeof posts.show; rules(): unknown }): Post }>
    expectTypeOf<Proof<Rules>>().toHaveProperty(
      'users.posts.show: handler takes the 0.5 request (`rules`), Route.api passes the ctx { endpoint, params, query, body }',
    )
    // H31 #308: the request's methods are the marker, not only rules(): a handler typed with a subset of the request
    type Param = With<{ show(req: { param(key: string): string }): Post }>
    expectTypeOf<Proof<Param>>().toHaveProperty(
      'users.posts.show: handler takes the 0.5 request (`param`), Route.api passes the ctx { endpoint, params, query, body }',
    )
    // `query` is a ctx key too: a function there is the request's method, not the schema output
    type Query = With<{ show(req: { query(key: string): string }): Post }>
    expectTypeOf<Proof<Query>>().toHaveProperty(
      'users.posts.show: handler takes the 0.5 request (`query`), Route.api passes the ctx { endpoint, params, query, body }',
    )
    // a value that is a request member but not a method is a missing requirement (a middleware extension)
    type Ip = With<{ show(ctx: Ctx<typeof posts.show, { ip: string }>): Post }>
    expectTypeOf<Proof<Ip>>().toHaveProperty('users.posts.show: handler requires `ip`, route does not provide it (add middleware / .bind())')
    // ... and so is a method the request does not have
    type Other = With<{ show(ctx: Ctx<typeof posts.show, { report(key: string): string }>): Post }>
    expectTypeOf<Proof<Other>>().toHaveProperty('users.posts.show: handler requires `report`, route does not provide it (add middleware / .bind())')
  })

  test('an endpoint named after a base Controller member has no handler on a bare controller', () => {
    const odd = defineContract()({ exposed: endpoint.get('/') })
    class Bare extends Controller {}
    expectTypeOf<VerifyController<'odd', typeof odd, '/odd', Bare>>().toHaveProperty('odd.exposed: controller has no handler for this endpoint')
  })

  test('a wrong return type', () => {
    type Wrong = With<{ index(): string }>
    expectTypeOf<Proof<Wrong>>().toHaveProperty('users.posts.index: return type does not match the response schema')
    // without a response schema the handler returns nothing
    type Returns = With<{ destroy(): { gone: true } }>
    expectTypeOf<Proof<Returns>>().toHaveProperty('users.posts.destroy: return type does not match the response schema')
  })

  test('a .bind() key that is not a path param', () => {
    expectTypeOf<Proof<PostController, {}, { comment: typeof PostModel }>>().toHaveProperty(
      '.bind(): `comment` is not a path param of any endpoint in users.posts',
    )
  })

  test('.authorize() without a policy, or with a policy that has no method for it', () => {
    expectTypeOf<Proof<PostController, {}, {}, {}>>().toHaveProperty("users.posts.destroy: endpoint has .authorize() but r.contract() has no { policy }")
    class Empty { show() { return true } }
    expectTypeOf<Proof<PostController, {}, {}, { policy: typeof Empty }>>().toHaveProperty(
      'users.posts.destroy: .authorize() needs a `destroy` method or `before` on the policy',
    )
    class Nothing {}
    expectTypeOf<Proof<PostController, {}, {}, { policy: typeof Nothing }>>().toHaveProperty(
      'users.posts.destroy: .authorize() needs a `destroy` method or `before` on the policy',
    )
    // a property that is not a method doesn't count, for the endpoint's name or for before
    class Fields { destroy = 1; before = true }
    expectTypeOf<Proof<PostController, {}, {}, { policy: typeof Fields }>>().toHaveProperty(
      'users.posts.destroy: .authorize() needs a `destroy` method or `before` on the policy',
    )
    // a policy that may be undefined is no policy
    const maybe = Math.random() > 1 ? PostPolicy : undefined
    expectTypeOf<Proof<PostController, {}, {}, { policy: typeof maybe }>>().toHaveProperty(
      'users.posts.destroy: endpoint has .authorize() but r.contract() has no { policy }',
    )
    // @ts-expect-error users.posts.destroy: endpoint has .authorize() but r.contract() has no { policy }
    Route.api(appApi, (r) => [r.contract(posts, PostController, { policy: maybe })])
    // .authorize(flag) with a boolean flag may authorize, so it is checked too
    const flag = Math.random() > 1
    const flagged = defineContract()({ destroy: endpoint.delete('/:post').auth().authorize(flag) })
    expectTypeOf<VerifyController<'flagged', typeof flagged, '/f', { destroy(): void }>>().toHaveProperty(
      'flagged.destroy: endpoint has .authorize() but r.contract() has no { policy }',
    )
    // @ts-expect-error users.posts.destroy: endpoint has .authorize() but r.contract() has no { policy }
    Route.api(appApi, (r) => [r.contract(posts, PostController)])
    // @ts-expect-error users.posts.destroy: .authorize() needs a `destroy` method or `before` on the policy
    Route.api(appApi, (r) => [r.contract(posts, PostController, { policy: Empty })])
  })
})

describe('Ctx, Result and ControllerOf', () => {
  test('Ctx is BaseCtx (endpoint, params, query, body) plus Requires, params merged one level deep', () => {
    expectTypeOf<Ctx<typeof posts.show>>().toEqualTypeOf<{ readonly endpoint: typeof posts.show; params: { post: string }; query: undefined; body: undefined }>()
    expectTypeOf<Ctx<typeof posts.show>>().toEqualTypeOf<BaseCtx<typeof posts.show>>()
    expectTypeOf<Ctx<typeof posts.show, { user: User }>['user']>().toEqualTypeOf<User>()
    expectTypeOf<Ctx<typeof posts.show, { params: { post: PostModel; user: User } }>['params']>().toEqualTypeOf<{ post: PostModel; user: User }>()
    // H3 flipped this: the runtime builds params, so destructuring it compiles
    const show = ({ params }: Ctx<typeof posts.show>) => params.post
    expectTypeOf(show).returns.toEqualTypeOf<string>()
  })

  test('Result is the response schema input, void without one', () => {
    expectTypeOf<Result<typeof posts.show>>().toEqualTypeOf<{ id: number; title: string }>()
    expectTypeOf<Result<typeof posts.destroy>>().toEqualTypeOf<void>()
  })

  test('implements ControllerOf reports a missing handler or a wrong return at the class', () => {
    class Good extends Controller implements ControllerOf<typeof posts> {
      index() { return [] as Post[] }
      show() { return { id: 1, title: '' } }
      destroy() {}
    }
    void Good
    // @ts-expect-error Class 'Partial' incorrectly implements ControllerOf: destroy is missing
    class Partial extends Controller implements ControllerOf<typeof posts> {
      index() { return [] as Post[] }
      show() { return { id: 1, title: '' } }
    }
    class Wrong extends Controller implements ControllerOf<typeof posts> {
      // @ts-expect-error index returns a string, not the response schema input
      index() { return 'posts' }
      show() { return { id: 1, title: '' } }
      destroy() {}
    }
    void Partial
    void Wrong
  })
})

describe('a handler ctx with optional keys only (H64 #524)', () => {
  const open = defineContract()({ show: endpoint.get('/:post').response(Post) })
  const guarded = defineContract()({ show: endpoint.get('/:post').auth().response(Post) })
  const inherited = defineContract()({ show: endpoint.get('/:post').public().response(Post) }, { auth: true })
  type Open<I, X extends object = {}, B = {}> = VerifyController<'open', typeof open, Path, I, X, B>
  type Guarded<I> = VerifyController<'guarded', typeof guarded, Path, I>
  type Public<I> = VerifyController<'inherited', typeof inherited, Path, I>
  type Handler<Ctx> = { show(ctx: Ctx): Post }
  const REFUSED = 'open.show: handler ctx does not accept what the route provides'

  test('is accepted on a public route', () => {
    expectTypeOf<Open<Handler<{ user?: User }>>>().toEqualTypeOf<unknown>()
    expectTypeOf<Public<Handler<{ user?: User }>>>().toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<{ user?: User; tenant?: string }>>>().toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<{ user?: User } | undefined>>>().toEqualTypeOf<unknown>()
    expectTypeOf<Open<{ show(ctx?: { user?: User }): Post }>>().toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<{ user?: User } | { admin?: User }>>>().toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<{ user?: never }>>>().toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<{}>>>().toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<unknown>>>().toEqualTypeOf<unknown>()
  })

  test('is accepted on a guarded route, next to middleware and bindings', () => {
    expectTypeOf<Guarded<Handler<{ admin?: User }>>>().toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<{ user?: User }>, { trace: string }>>().toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<{ trace?: string }>, { trace: string }>>().toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<{ post?: PostModel }>, {}, { post: typeof PostModel }>>().toEqualTypeOf<unknown>()
  })

  test('keeps a key the route provides with another type refused', () => {
    expectTypeOf<Open<Handler<{ trace?: number }>, { trace: string }>>().toHaveProperty(
      'open.show: `trace` provided by the route does not match the handler (missing .bind()?)',
    )
    expectTypeOf<Guarded<Handler<{ user?: number }>>>().toHaveProperty(
      "guarded.show: `user` of the ctx does not match the guard's user type (the auth capability's guard)",
    )
    expectTypeOf<Open<Handler<{ params?: { post?: PostModel } }>>>().toHaveProperty(REFUSED)
    // no member of the union takes the ctx
    expectTypeOf<Open<Handler<{ trace?: number } | { trace?: boolean }>, { trace: string }>>().not.toEqualTypeOf<unknown>()
  })

  test('keeps a key the route does not provide refused', () => {
    expectTypeOf<Open<Handler<{ user: User }>>>().toHaveProperty(
      'open.show: handler requires `user`, route has no auth (add auth: true or a guard to the endpoint, its contract or a scope)',
    )
    expectTypeOf<Open<Handler<{ user?: User; tenant: string }>>>().toHaveProperty(
      'open.show: handler requires `tenant`, route does not provide it (add middleware / .bind())',
    )
    expectTypeOf<Open<Handler<string>>>().not.toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<number>>>().not.toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<null>>>().not.toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<undefined>>>().not.toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<never>>>().not.toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<Record<string, never>>>>().not.toEqualTypeOf<unknown>()
  })

  test('compares the keys of the whole ctx union', () => {
    type X = { trace: string }
    // a wrong-typed optional key is not passed by a member that does not name it
    expectTypeOf<Open<Handler<{ trace?: number } | { other?: string }>, X>>().not.toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<{ other?: string } | { trace?: number }>, X>>().not.toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<{ trace?: number } | { other?: string } | undefined>, X>>().not.toEqualTypeOf<unknown>()
    // wrong-typed alone, and next to a right one
    expectTypeOf<Open<Handler<{ trace?: number }>, X>>().not.toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<{ trace?: number; extra?: string }>, X & { extra: string }>>().not.toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<{ trace?: number } | { other?: string }>, X & { other: string }>>().toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<{ a?: string } | { b?: string }>, X>>().toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<{ trace?: string } | { other?: string }>, X>>().toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<{ other?: string }>, X>>().toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<any>, X>>().toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<unknown>, X>>().toEqualTypeOf<unknown>()
    expectTypeOf<Open<{ show(): Post }, X>>().toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<{ need: string }>, X>>().toHaveProperty(
      'open.show: handler requires `need`, route does not provide it (add middleware / .bind())',
    )
    expectTypeOf<Open<Handler<never>, X>>().not.toEqualTypeOf<unknown>()
  })

  test('reads inherited names as the runtime object has them', () => {
    // every object has a constructor, which is a function
    expectTypeOf<Open<Handler<{ constructor?: string }>>>().not.toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<{ constructor?: Function }>>>().toEqualTypeOf<unknown>()
    expectTypeOf<Open<Handler<{ __proto__?: string }>>>().toEqualTypeOf<unknown>()
  })

  test('passes at r.contract()', () => {
    const app = defineApi({ open: { contract: open, path: '/api/open', scopes: [] } })
    class OpenController extends Controller {
      show(_ctx: { user?: User }) { return { id: 1, title: 't' } }
    }
    class NeedsController extends Controller {
      show(_ctx: { user: User }) { return { id: 1, title: 't' } }
    }
    Route.api(app, (r) => [r.contract(open, OpenController)])
    // @ts-expect-error a public route has no user
    Route.api(app, (r) => [r.contract(open, NeedsController)])
  })
})
