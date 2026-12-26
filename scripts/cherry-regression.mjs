// Independent acceptance contract for CherryHQ/cherry-studio#29699.
// Injected only into the isolated copy of its existing Vitest suite.
export const cases = [
  'ERR_NAME_NOT_RESOLVED', 'ERR_CONNECTION_REFUSED', 'ERR_CONNECTION_CLOSED',
  'ERR_NETWORK_CHANGED', 'ERR_INTERNET_DISCONNECTED', 'ERR_TIMED_OUT',
  'ERR_CERT_AUTHORITY_INVALID', 'ERR_PROXY_CONNECTION_FAILED', 'ERR_UNSAFE_PORT',
];

export function regressions(extended) {
  const controls = extended ? `
  it.each(['net::ERR_UNKNOWN_UPDATE', 'unexpected net::ERR_TIMED_OUT', 'net::ERR_TIMED_OUT (internal)'])(
    'keeps unrecognized updater errors reportable: %s',
    (message) => {
      expect(shouldReportFailure(classifyUpdateFailure(new Error(message)))).toBe(true)
    }
  )
  it('preserves a TypeError even if the message resembles a transport code', () => {
    expect(classifyUpdateFailure(new TypeError('net::ERR_TIMED_OUT')).kind).toBe('defect')
  })
  it('keeps a signature failure reportable even with a Chromium message', () => {
    const error = Object.assign(new Error('net::ERR_TIMED_OUT'), { code: 'ERR_UPDATER_INVALID_SIGNATURE' })
    expect(classifyUpdateFailure(error).reason).toBe('update_package_invalid')
  })` : '';
  return `
describe('Chromium updater transport failures', () => {
  it.each([
${cases.map(c => "    'net::" + c + "'").join(',\n')}
  ])('keeps Chromium network failure local: %s', (message) => {
    const facts = classifyUpdateFailure(new Error(message))
    expect(facts).toEqual({ source: 'environment', kind: 'expected', reason: 'update_unavailable', outcome: 'failed' })
    expect(shouldReportFailure(facts)).toBe(false)
  })${controls}
})
`;
}
