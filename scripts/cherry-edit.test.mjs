import { describe, expect, it } from 'vitest';
import { validateCondition } from './cherry-edit.mjs';

describe('Untrusted issue edit boundary', () => {
  it('accepts a pure comparison on the allowed input', () => {
    const code = "error instanceof Error && ['net::ERR_TIMED_OUT'].includes(error.message)";
    expect(validateCondition(code)).toEqual(code);
  });
  it.each([
    'process.exit()', 'error.message = code', 'error.constructor', 'globalThis', 'eval(code)',
    "['net::ERR_TIMEOUT'].includes(error.toString())", 'code) || (fetch(code)',
    'error instanceof Error /* untrusted */', 'code && error.stack', 'code || process.env.HOME',
  ])('rejects out-of-scope edits before running Vitest (%s)', code => {
    expect(() => validateCondition(code)).toThrow();
  });
});
