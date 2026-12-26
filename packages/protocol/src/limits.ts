import { z } from 'zod';

/**
 * Zod collects a problem for every wrong entry, so a small request with many of them can use up the
 * memory (GHSA-mrhx-c7xc-m3w5). It stops at once only if a list has a maximum. No real request
 * comes near this one.
 */
export const MAX_LIST_ITEMS = 10_000;

/** A list from outside. Every list in a schema needs a maximum. */
export const limitedList = <T extends z.ZodType>(item: T, max = MAX_LIST_ITEMS) =>
  z.array(item).max(max);

/** The same for an object with any keys. Zod has no maximum for these, so this counts first. */
export const limitedRecord = <T extends z.ZodType>(value: T, max = MAX_LIST_ITEMS) =>
  z
    .custom<any>(
      (input) => !input || typeof input !== 'object' || Object.keys(input).length <= max,
      `More than ${max} entries`
    )
    .pipe(z.record(z.string(), value));
