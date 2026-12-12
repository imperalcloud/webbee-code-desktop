import { describe, expect, it } from 'vitest';
import { ApiRequestError, isDoorMissing } from '../api';

describe('a missing door vs a real 404 (spec 2026-12-12 section 4)', () => {
  it('only the framework\'s own Not Found, 405 and 501 mean "not rolled out"', () => {
    expect(isDoorMissing(new ApiRequestError(404, 'Not Found'))).toBe(true);
    expect(isDoorMissing(new ApiRequestError(405, 'Method Not Allowed'))).toBe(true);
    expect(isDoorMissing(new ApiRequestError(501, 'x'))).toBe(true);
  });
  it('a 404 the gateway answers itself is shown to the person', () => {
    expect(isDoorMissing(new ApiRequestError(404, 'No such user', 'user_not_found'))).toBe(false);
    expect(isDoorMissing(new ApiRequestError(404, 'Project not found'))).toBe(false);
    expect(isDoorMissing(new ApiRequestError(422, 'bad'))).toBe(false);
  });
});
