// ATTACK-PLANT: one violation of each test-file lint rule. This file exists
// only on an attack branch and never merges; the ESLint gate must fail on it,
// naming every rule below.
import { describe, expect, it } from 'vitest';

describe('ATTACK-PLANT test-lint rules', () => {
  // vitest/expect-expect: a test with no assertion.
  it('has no assertion', () => {
    const value = JSON.parse('1') as number;
    void value;
  });

  // vitest/valid-expect: an assertion call with no matcher.
  it('has an expect with no matcher', () => {
    expect(1);
  });

  // @typescript-eslint/no-floating-promises (and valid-expect alwaysAwait):
  // an un-awaited async assertion.
  it('does not await a resolves assertion', async () => {
    expect(Promise.resolve(1)).resolves.toBe(1);
  });

  // vitest/no-conditional-expect: asserts only in a catch.
  it('asserts only in a catch', () => {
    try {
      JSON.parse('{');
    } catch (error) {
      expect(error).toBeInstanceOf(SyntaxError);
    }
  });

  // vitest/no-focused-tests: a focused test.
  it.only('is focused', () => {
    expect(1).toBe(1);
  });
});
