/**
 * Exhaustiveness checking utility for discriminated unions.
 * Ensures at compile time that all variants of a discriminated union have been handled.
 */
export function assertNever(value: never, customMessage?: string): never {
  throw new Error(
    customMessage ?? `Unhandled discriminated union variant: ${JSON.stringify(value)}`
  );
}
