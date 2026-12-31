// One parameter name with two binary values: a Buffer is one value only with a Buffer, a plain Uint8Array only with a
// plain Uint8Array. The model query below binds the name once in its conditions and once in a common table expression.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { applyLookupScope, type LookupQueryBuilder } from "../src/guard/lookupScope";

/** A model query whose generated SQL merges the common table expression's `:value` over the condition's own. */
const modelQuery = (own: unknown, cte: unknown): LookupQueryBuilder => {
  const expressionMap = {
    wheres: [],
    parameters: { value: own } as Record<string, unknown>,
    commonTableExpressions: [{ queryBuilder: { expressionMap: { queryType: "select", parameters: { value: cte } } } }],
  };
  return {
    expressionMap,
    where: () => undefined,
    andWhere: () => undefined,
    getQuery: () => {
      expressionMap.parameters.value = cte;
      return "";
    },
  };
};

const apply = (own: unknown, cte: unknown) =>
  () => applyLookupScope(modelQuery(own, cte), { kind: "fields", fields: { id: 1 } });

class Bytes extends Uint8Array {}
class Blob_ extends Buffer {}
/** A subclass whose own prototype defines what a built-in typed array prototype defines. */
class Sized extends Uint8Array {}
Object.defineProperty(Sized.prototype, "BYTES_PER_ELEMENT", { value: 1 });

const buffer = (...bytes: number[]): Buffer => Buffer.from(bytes);
const array = (...bytes: number[]): Uint8Array => new Uint8Array(bytes);
const foreign = (...bytes: number[]): Uint8Array => runInNewContext(`new Uint8Array([${bytes.join(",")}])`);
const subclass = (...bytes: number[]): Uint8Array => new Bytes(bytes);
const bufferSubclass = (...bytes: number[]): Uint8Array => Object.setPrototypeOf(buffer(...bytes), Blob_.prototype);
/** `items` with no own element at `hole`. */
const holed = (hole: number, items: unknown[]): unknown[] => {
  const list = new Array<unknown>(items.length);
  items.forEach((item, index) => {
    if (index !== hole) list[index] = item;
  });
  return list;
};

describe("applyLookupScope() with one parameter name bound to two binary values", () => {
  it.each([
    ["two Buffers", buffer(1, 2), buffer(1, 2)],
    ["two empty Buffers", buffer(), buffer()],
    ["a Buffer and a view on a larger Buffer", buffer(1, 2), buffer(9, 1, 2, 9).subarray(1, 3)],
    ["two plain Uint8Arrays", array(1, 2), array(1, 2)],
    ["two empty Uint8Arrays", array(), array()],
    ["a Uint8Array and a view on a larger one", array(1, 2), array(9, 1, 2, 9).subarray(1, 3)],
    ["two Uint8Arrays of another realm", foreign(1, 2), foreign(1, 2)],
    ["Uint8Arrays of two realms", array(1, 2), foreign(1, 2)],
    ["lists of equal Buffers", [buffer(1)], [buffer(1)]],
  ])("takes %s of equal bytes as one value", (_label, own, cte) => {
    expect(apply(own, cte)).not.toThrow();
    expect(apply(cte, own)).not.toThrow();
  });

  it.each([
    ["different Buffers", buffer(1, 2), buffer(1, 3)],
    ["an empty and a filled Buffer", buffer(), buffer(0)],
    ["different Uint8Arrays", array(1, 2), array(1, 3)],
    ["different Uint8Arrays of two realms", array(1, 2), foreign(1, 3)],
    ["a Buffer and a Uint8Array", buffer(1, 2), array(1, 2)],
    ["an empty Buffer and an empty Uint8Array", buffer(), array()],
    ["a Buffer and a Uint8Array of another realm", buffer(1, 2), foreign(1, 2)],
    ["lists with a Buffer and a Uint8Array", [buffer(1)], [array(1)]],
    ["two instances of a Uint8Array subclass", subclass(1, 2), subclass(1, 2)],
    ["a Uint8Array and a subclass instance", array(1, 2), subclass(1, 2)],
    ["two instances of a subclass with its own BYTES_PER_ELEMENT", new Sized([1]), new Sized([1])],
    ["a Buffer and a subclass instance", buffer(1, 2), subclass(1, 2)],
    ["two instances of a Buffer subclass", bufferSubclass(1, 2), bufferSubclass(1, 2)],
    ["a Buffer and a Buffer subclass instance", buffer(1, 2), bufferSubclass(1, 2)],
    ["a Uint8Array and another typed array", array(1, 2), new Uint8ClampedArray([1, 2])],
    ["a Uint8Array and an object with its prototype", array(), Object.create(Uint8Array.prototype)],
    ["a Buffer and null", buffer(), null],
    ["a Buffer and undefined", buffer(), undefined],
    ["a Buffer and an empty string", buffer(), ""],
  ])("refuses %s", (_label, own, cte) => {
    expect(apply(own, cte)).toThrow("two conditions share a parameter name");
    expect(apply(cte, own)).toThrow("two conditions share a parameter name");
  });

  it.each([
    ["two lists with a hole at the same index", holed(0, [0, 1]), holed(0, [0, 1])],
    ["two empty lists of one length", new Array(2), new Array(2)],
  ])("takes %s as one value", (_label, own, cte) => {
    expect(apply(own, cte)).not.toThrow();
    expect(apply(cte, own)).not.toThrow();
  });

  it.each([
    ["a hole and an item", holed(0, [0, 1]), [2, 1]],
    ["a hole and undefined", holed(0, [0, 1]), [undefined, 1]],
    ["a trailing hole and an item", holed(1, [1, 0]), [1, 2]],
    ["nested lists with a hole and an item", [holed(0, [0, 1])], [[2, 1]]],
  ])("refuses lists with %s", (_label, own, cte) => {
    expect(apply(own, cte)).toThrow("two conditions share a parameter name");
    expect(apply(cte, own)).toThrow("two conditions share a parameter name");
  });

  it("takes one object bound twice as one value, whatever its class", () => {
    const value = subclass(1, 2);
    expect(apply(value, value)).not.toThrow();
  });
});
