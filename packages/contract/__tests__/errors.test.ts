import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { ContractError, defineError, endpoint, errors, isContractError } from '@laratype/contract'

describe('defineError', () => {
  it('returns a frozen factory carrying status and code', () => {
    const teapot = defineError(418, 'TEAPOT')

    expect(typeof teapot).toBe('function')
    expect([teapot.status, teapot.code]).toEqual([418, 'TEAPOT'])
    expect(Object.isFrozen(teapot)).toBe(true)
  })

  it('throws a ContractError with { message } as the default body', () => {
    const teapot = defineError(418, 'TEAPOT')
    const e = teapot()

    expect(e).toBeInstanceOf(ContractError)
    expect(e).toBeInstanceOf(Error)
    expect([e.status, e.code, e.body]).toEqual([418, 'TEAPOT', { message: 'TEAPOT' }])
    expect(e.message).toBe('TEAPOT')
    expect(teapot('I am a teapot').body).toEqual({ message: 'I am a teapot' })
    expect(() => {
      throw teapot()
    }).toThrow(ContractError)
  })

  it('builds the body with the body factory', () => {
    const EmailTaken = defineError(409, 'EMAIL_TAKEN', (email: string) => ({ message: 'Taken.', email }))
    const e = EmailTaken('ada@example.com')

    expect(e.body).toEqual({ message: 'Taken.', email: 'ada@example.com' })
    expect(e.message).toBe('Taken.')
    expect(defineError(409, 'X_Y', () => ({ email: 'a' }))().message).toBe('X_Y')
  })

  it('.is() compares the code and the status, not instanceof, so it works across bundles', () => {
    const EmailTaken = defineError(409, 'EMAIL_TAKEN')
    const otherCopy = defineError(409, 'EMAIL_TAKEN')

    expect(EmailTaken.is(otherCopy())).toBe(true)
    // a ContractError only: a plain object with the same fields (a client ClientFailure result) is not one
    expect(EmailTaken.is({ code: 'EMAIL_TAKEN', status: 409 })).toBe(false)
    expect(EmailTaken.is({ ok: false, code: 'EMAIL_TAKEN', status: 409, error: { message: 'x', email: 'a' } })).toBe(false)
    // another copy of the class: the Symbol.for brand, not instanceof
    const foreign = Object.defineProperty(new Error('x'), Symbol.for('laratype.contract-error'), { value: true })
    expect(EmailTaken.is(Object.assign(foreign, { code: 'EMAIL_TAKEN', status: 409, body: {} }))).toBe(true)
    expect(EmailTaken.is(defineError(409, 'EMAIL_USED')())).toBe(false)
    expect(EmailTaken.is(new Error('EMAIL_TAKEN'))).toBe(false)
    expect(EmailTaken.is(null)).toBe(false)
    expect(EmailTaken.is('EMAIL_TAKEN')).toBe(false)
  })

  it.each([['email_taken'], ['EmailTaken'], ['EMAIL-TAKEN'], ['_EMAIL'], ['EMAIL_'], ['A__B'], ['']])('rejects the non-UPPER_SNAKE code %j', (code) => {
    expect(() => defineError(409, code)).toThrow(/must be UPPER_SNAKE/)
  })

  it('rejects, when the error is created, a body with its own code (the wire format is { code, ...body })', () => {
    const Bad = defineError(409, 'BAD', (() => ({ code: 'OTHER', message: 'x' })) as never)
    expect(() => Bad()).toThrow(
      new TypeError('[@laratype/contract] BAD: the body must not have its own "code" key (the error is sent as { code, ...body })'),
    )
  })

  it.each([
    ['a string', 'taken', 'string'],
    ['a number', 42, 'number'],
    ['a boolean', true, 'boolean'],
    ['undefined', undefined, 'undefined'],
    ['null', null, 'null'],
    ['an array', ['a'], 'an array'],
    ['a function', () => 1, 'function'],
  ])('rejects, when the error is created, a body that is %s', (_, value, got) => {
    const Bad = defineError(409, 'BAD', (() => value) as never)
    expect(() => Bad()).toThrow(
      new TypeError(`[@laratype/contract] BAD: the body must be an object, got ${got} (the error is sent as { code, ...body })`),
    )
  })

  it.each([
    ['a Map', () => new Map(), 'Map'],
    ['a Set', () => new Set(), 'Set'],
    ['a Date', () => new Date(0), 'Date'],
    ['a class instance', () => new (class Payload { message = 'x' })(), 'Payload'],
  ])('rejects, when the error is created, a body that is %s: only plain objects', (_, make, got) => {
    const Bad = defineError(409, 'BAD', make as never)
    expect(() => Bad()).toThrow(
      new TypeError(`[@laratype/contract] BAD: the body must be a plain object, got ${got} (the error is sent as { code, ...body })`),
    )
  })

  it('accepts a plain object from another realm (iframe, vm)', () => {
    const foreign = runInNewContext('({ message: "x" })') as { message: string }
    expect(Object.getPrototypeOf(foreign)).not.toBe(Object.prototype)
    expect(defineError(409, 'OK_REALM', () => foreign)().body).toBe(foreign)
    expect(() => defineError(409, 'BAD', (() => runInNewContext('new Map()')) as never)()).toThrow(/must be a plain object, got Map/)
  })

  it('rejects an object whose prototype is a bare null-prototype object (not the Object.prototype of a realm)', () => {
    const body = Object.create(Object.create(null) as object) as Record<string, string>
    body.message = 'x'
    expect(() => defineError(409, 'BAD', () => body)()).toThrow(/must be a plain object, got an object with a custom prototype/)
    // a vm realm's plain object still passes
    expect(defineError(409, 'OK_VM', () => runInNewContext('({ message: "x" })') as { message: string })().body).toEqual({ message: 'x' })
  })

  it('accepts a body with a null prototype', () => {
    const body = Object.assign(Object.create(null) as Record<string, string>, { message: 'x' })
    expect(defineError(409, 'OK_NULL', () => body)().body).toBe(body)
  })

  it('accepts the default { message } body and the catalog bodies', () => {
    expect(defineError(409, 'OK')().body).toEqual({ message: 'OK' })
    expect(errors.validation({ name: ['Required'] }).body).toEqual({ message: 'The given data was invalid.', errors: { name: ['Required'] } })
  })

  it('rejects a status outside 400-599: a declared error must classify as a failure', () => {
    for (const status of [200, 204, 302, 399, 600]) {
      expect(() => defineError(status as never, 'X')).toThrow(
        new TypeError(`[@laratype/contract] defineError: status ${status} must be an error status (400-599)`),
      )
    }
    expect(defineError(400, 'X').status).toBe(400)
    expect(defineError(599, 'X').status).toBe(599)
  })

  it('new ContractError() checks the status and the body too, so it cannot bypass defineError', () => {
    expect(() => new ContractError(200 as never, 'X', { message: 'x' })).toThrow(
      new TypeError('[@laratype/contract] ContractError: status 200 must be an error status (400-599)'),
    )
    expect(() => new ContractError(409, 'X', { code: 'Y' })).toThrow(/X: the body must not have its own "code" key/)
    expect(() => new ContractError(409, 'X', 'text')).toThrow(/X: the body must be an object, got string/)
    expect(new ContractError(409, 'X', { message: 'ok' }).message).toBe('ok')
  })

  it('rejects a non-integer status and a non-function body', () => {
    // @ts-expect-error 4.5 is not a failure status
    expect(() => defineError(4.5, 'X')).toThrow(/invalid status/)
    expect(() => defineError('404' as never, 'X')).toThrow(/invalid status/)
    expect(() => defineError(404, 'X', { message: 'x' } as never)).toThrow(/body must be a function/)
  })
})

describe('isContractError', () => {
  it('is true for any error def\'s error, the catalog ones included', () => {
    expect(isContractError(defineError(409, 'EMAIL_TAKEN', (email: string) => ({ email }))('a@b.c'))).toBe(true)
    expect(isContractError(errors.notFound())).toBe(true)
    expect(isContractError(errors.validation({ name: ['Required'] }))).toBe(true)
  })

  it('checks the brand, not instanceof, so an error of another package copy counts', () => {
    const foreign = Object.defineProperty(new Error('x'), Symbol.for('laratype.contract-error'), { value: true })
    expect(isContractError(Object.assign(foreign, { status: 409, code: 'EMAIL_TAKEN', body: {} }))).toBe(true)
  })

  it('is false for an unbranded value with the same fields, and for any other error', () => {
    expect(isContractError({ status: 409, code: 'EMAIL_TAKEN', body: {} })).toBe(false)
    expect(isContractError(Object.assign(new Error('x'), { status: 409, code: 'EMAIL_TAKEN', body: {} }))).toBe(false)
    expect(isContractError(new Error('EMAIL_TAKEN'))).toBe(false)
    expect(isContractError(null)).toBe(false)
    expect(isContractError('EMAIL_TAKEN')).toBe(false)
  })

  it.each([
    ['a 2xx status', { status: 200 }],
    ['a non-integer status', { status: 404.5 }],
    ['a code that is not a string', { code: 404 }],
    ['a null body', { body: null }],
    ['an array body', { body: ['x'] }],
    // a null-prototype array is still an array: its indices would go on the wire as the body (H33 #313)
    ['a null-prototype array body', { body: Object.setPrototypeOf(['x'], null) }],
    ['a string body', { body: 'x' }],
    // H33 #313: a Map, Date or class instance spreads to nothing, so the wire body would lose it: not a contract error
    ['a Map body', { body: new Map() }],
    ['a Set body', { body: new Set() }],
    ['a Date body', { body: new Date(0) }],
    ['a class-instance body', { body: new (class Body { readonly x = 1 })() }],
    ['a body with a custom prototype', { body: Object.create({ message: 'x' }) }],
    ['a body with its own code', { body: { code: 'OTHER', message: 'x' } }],
  ])('is false for an error changed after it was created: %s', (_, change) => {
    expect(isContractError(Object.assign(errors.notFound(), change))).toBe(false)
  })

  it('accepts a null-prototype and another realm\'s plain-object body', () => {
    expect(isContractError(Object.assign(errors.notFound(), { body: Object.create(null) }))).toBe(true)
    const foreign = Object.assign(new Error('x'), { status: 409, code: 'EMAIL_TAKEN', body: runInNewContext('({ email: "a@b.c" })') })
    Object.defineProperty(foreign, Symbol.for('laratype.contract-error'), { value: true })
    expect(isContractError(foreign)).toBe(true)
  })

  it('is false for a body whose getPrototypeOf throws, never throwing itself', () => {
    const hostile = { status: 409, code: 'EMAIL_TAKEN', body: new Proxy({}, { getPrototypeOf() { throw new TypeError('getPrototypeOf') } }) }
    Object.defineProperty(hostile, Symbol.for('laratype.contract-error'), { value: true })
    expect(isContractError(hostile)).toBe(false)
  })
})

describe('built-in errors', () => {
  it.each([
    ['unauthorized', 401, 'UNAUTHORIZED'],
    ['forbidden', 403, 'FORBIDDEN'],
    ['notFound', 404, 'NOT_FOUND'],
    ['validation', 422, 'VALIDATION_ERROR'],
    ['tooManyRequests', 429, 'TOO_MANY_REQUESTS'],
  ] as const)('%s -> %i %s', (name, status, code) => {
    expect([errors[name].status, errors[name].code]).toEqual([status, code])
    expect(Object.isFrozen(errors[name])).toBe(true)
  })

  it('has exactly the documented built-ins (no conflict) and is frozen', () => {
    expect(Object.keys(errors).sort()).toEqual(['forbidden', 'notFound', 'tooManyRequests', 'unauthorized', 'validation'])
    expect(Object.isFrozen(errors)).toBe(true)
  })

  it('builds default bodies; validation carries the error bag', () => {
    expect(errors.notFound().body).toEqual({ message: 'Not Found.' })
    expect(errors.forbidden('Nope.').body).toEqual({ message: 'Nope.' })
    expect(errors.validation({ email: ['Required'] }).body).toEqual({ message: 'The given data was invalid.', errors: { email: ['Required'] } })
    expect(errors.notFound.is(errors.notFound())).toBe(true)
    expect(errors.notFound.is(errors.forbidden())).toBe(false)
    // the same code with another status is another error, both ways
    const Gone = defineError(410, 'NOT_FOUND')
    expect(errors.notFound.is(Gone())).toBe(false)
    expect(Gone.is(errors.notFound())).toBe(false)
    expect(Gone.is(Gone())).toBe(true)
  })

  it('plugs into .throws() as-is', () => {
    const e = endpoint.get('/search').throws(errors.notFound, errors.forbidden)

    expect(e.def.throws).toEqual([errors.notFound, errors.forbidden])
    expect(e.def.throws[0]).toBe(errors.notFound)
  })
})
