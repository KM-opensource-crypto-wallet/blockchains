import {describeApiError} from './apiError';

describe('describeApiError', () => {
  it('keeps only the status, code and message of an axios error', () => {
    const error = {
      message: 'Request failed with status code 500',
      code: 'ERR_BAD_RESPONSE',
      config: {
        url: '/notification-subscriptions',
        headers: {Authorization: 'Bearer token'},
        data: '{"walletAddress":"bc1qexample","oneSignalPlayerId":"p-1"}',
      },
      request: {responseURL: 'https://api.example/notification-subscriptions'},
      response: {
        status: 500,
        headers: {'x-request-id': 'r-1'},
        data: {userId: 'u-1', message: 'failed for wallet bc1qexample'},
      },
    };
    const out = describeApiError(error);
    expect(JSON.parse(out)).toEqual({
      status: 500,
      code: 'ERR_BAD_RESPONSE',
      message: 'Request failed with status code 500',
    });
    expect(out).not.toMatch(/bc1qexample|p-1|u-1|token|notification/);
  });

  it('handles an error without a response', () => {
    expect(JSON.parse(describeApiError(new Error('Network Error')))).toEqual({
      message: 'Network Error',
    });
  });

  it('caps a long message', () => {
    const {message} = JSON.parse(describeApiError({message: 'x'.repeat(500)}));
    expect(message).toHaveLength(200);
  });

  it('never throws on odd input', () => {
    expect(JSON.parse(describeApiError(undefined))).toEqual({});
    expect(JSON.parse(describeApiError('plain text'))).toEqual({});
    expect(
      JSON.parse(describeApiError({response: {status: '500'}, code: {}})),
    ).toEqual({});
  });
});
