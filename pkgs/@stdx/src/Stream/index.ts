/**
 * Transform and collect sync or async iterables, decode UTF-8 chunks and split lines.
 * @module
 */
/** Lazy transforms over synchronous iterables. */
export * as Iter from "./Iter.ts";
/** Lazy transforms over async iterables with concurrency and cancellation. */
export * as AsyncIter from "./AsyncIter.ts";
/** Decode byte streams to text and split them into lines. */
export * as TextStream from "./TextStream.ts";
