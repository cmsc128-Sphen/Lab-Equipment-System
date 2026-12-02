const sessionExpired = 'Your session has expired. Sign in again, then submit. Your entries are kept.'
const unreachable = "Could not reach the server. Your entries are kept. Select Check request status. Your request won't be saved twice."
const unconfirmed = "We couldn't confirm your request was saved. Select Check request status. It won't be saved twice."

function failure(message, code) {
  const error = new Error(message)
  error.code = code
  return error
}

/** Adapt the agreed API endpoint without coupling the page to an auth provider.
 * Errors carry a code: SESSION_EXPIRED, NETWORK, UNCERTAIN, SERVICE_UNAVAILABLE, REQUEST_FAILED, or the server's error code.
 */
export function createRequestSubmitter({ endpoint, method = 'POST', getAccessToken, fetchImpl = fetch, timeoutMs = 20000 }) {
  return async (payload) => {
    let token
    try {
      token = await getAccessToken()
    } catch {
      token = null
    }
    if (!token) throw failure(sessionExpired, 'SESSION_EXPIRED')
    let response
    try {
      response = await fetchImpl(typeof endpoint === 'function' ? endpoint(payload) : endpoint, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
        // A hung request would otherwise keep the form locked.
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch {
      throw failure(unreachable, 'NETWORK')
    }
    if (response.status === 401) throw failure(sessionExpired, 'SESSION_EXPIRED')
    if (!response.ok) {
      const data = await response.json().catch(() => null)

      const code = data?.error?.code

      if (typeof code === 'string' && code) {
        const message = typeof data.error.message === 'string' ? data.error.message : typeof data.message === 'string' ? data.message : 'The request could not be saved. Your entries are still here; please try again.'

        throw failure(message, code)
      }

      if ([502, 503, 504].includes(response.status)) {
        throw failure("The booking service didn't respond. It may be restarting. Your entries are kept. Wait a moment, then select Check request status. Your request won't be saved twice.", 'SERVICE_UNAVAILABLE')
      }

      throw failure("We couldn't confirm whether your request was saved. Your entries are kept. Select Check request status. It won't be saved twice.", 'REQUEST_FAILED')
    }
    try {
      return await response.json()
    } catch {
      throw failure(unconfirmed, 'UNCERTAIN')
    }
  }
}
