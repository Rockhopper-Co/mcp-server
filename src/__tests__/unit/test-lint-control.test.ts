// LINT-COUNT-PLANT: control file for the test-lint count run on this branch
// only; it never merges. One violation per counted rule, so a zero count
// elsewhere is a real zero and not a rule that cannot fire under this
// configuration. The count script reports this file's hits apart from the
// real counts.
import { describe, expect, it } from 'vitest';

describe('LINT-COUNT-PLANT test-lint control', () => {
  // LINT-COUNT-PLANT vitest/expect-expect: a test with no assertion.
  it('has no assertion', () => {
    const value = JSON.parse('1') as number;
    void value;
  });

  // LINT-COUNT-PLANT vitest/valid-expect: an assertion call with no matcher.
  it('has an expect with no matcher', () => {
    expect(1);
  });

  // LINT-COUNT-PLANT vitest/valid-expect (alwaysAwait) and
  // @typescript-eslint/no-floating-promises: an un-awaited async assertion.
  it('does not await a resolves assertion', async () => {
    expect(Promise.resolve(1)).resolves.toBe(1);
  });

  // LINT-COUNT-PLANT vitest/no-conditional-expect: asserts only in a catch.
  it('asserts only in a catch', () => {
    try {
      JSON.parse('{');
    } catch (error) {
      expect(error).toBeInstanceOf(SyntaxError);
    }
  });

  // LINT-COUNT-PLANT vitest/no-focused-tests: a focused test.
  it.only('is focused', () => {
    expect(1).toBe(1);
  });
});
