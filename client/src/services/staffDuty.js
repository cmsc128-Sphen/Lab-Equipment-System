export async function updateStaffDuty({ accessToken, profileId, isOnDuty, signal, fetchImpl = fetch }) {
    if (!accessToken) {
        throw new Error('Sign in again before changing duty status.')
    }

    if (typeof isOnDuty !== 'boolean') {
        throw new Error('Choose On duty or Off duty.')
    }

    let response

    try {
        response = await fetchImpl('/api/staff/me/duty', {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ isOnDuty }),
            signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
            cache: 'no-store',
        })
    } catch {
        throw new Error('Unable to confirm your duty status. Refresh before changing it again.')
    }

    const result = await response.json().catch(() => null)

    if (!response.ok) {
        throw new Error(result?.error?.message || 'Unable to update duty status. Refresh and try again.')
    }

    if (result?.profileId !== profileId || result.isOnDuty !== isOnDuty
        || !Number.isSafeInteger(result.assignedNotifications) || result.assignedNotifications < 0
        || !Number.isSafeInteger(result.releasedNotifications) || result.releasedNotifications < 0) {
        throw new Error('The server returned an invalid duty status. Refresh before trying again.')
    }

    return result
}
