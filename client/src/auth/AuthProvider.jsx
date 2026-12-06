import { useEffect, useRef, useState } from 'react'

import { AuthContext } from './AuthContext.js'

import { getSupabase } from './supabase.js'

import { loadAccount } from './loadAccount.js'

import { updateStaffDuty } from '../services/staffDuty.js'
import { clearInventoryCart, clearInventoryCartForReauth } from '../student/inventoryCart.js'

export default function AuthProvider({ children }) {
    const [account, setAccount] = useState({
        session: null,
        profile: null,
        loading: true,
        error: '',
    })

    const [retry, setRetry] = useState(0)
    const activeUserId = useRef(null)
    const cartCleanupFailed = useRef(false)

    useEffect(() => {
        let active = true

        let version = 0

        let controller

        let timer

        let subscription

        try {
            const supabase = getSupabase()

            const listener = supabase.auth.onAuthStateChange((_event, session) => {
                if (!active) {
                    return
                }

                const signedOutUserId = session ? null : activeUserId.current
                activeUserId.current = session?.user.id ?? null
                if (session) {
                    cartCleanupFailed.current = false
                }

                version += 1

                const currentVersion = version

                clearTimeout(timer)

                controller?.abort()

                // Keep an already verified user's page mounted during token refreshes.
                setAccount((current) => {
                    const sameUser = session && current.session?.user.id === session.user.id

                    if (sameUser && current.profile) {
                        return { ...current, session }
                    }

                    return { session, profile: null, loading: Boolean(session), error: '' }
                })

                if (!session) {
                    if (signedOutUserId) {
                        try {
                            // Expired sessions keep unresolved attempts; a deliberate signOut() clears them afterwards.
                            clearInventoryCartForReauth(signedOutUserId)
                        } catch {
                            cartCleanupFailed.current = true
                            setAccount({
                                session: null,
                                profile: null,
                                loading: false,
                                error: 'You are signed out, but your saved booking cart could not be cleared from this browser.',
                            })
                        }
                    }
                    return
                }

                // Defer API work until Supabase has released its auth callback lock.
                timer = setTimeout(async () => {
                    controller = new AbortController()

                    try {
                        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])

                        const profile = await loadAccount(session, signal)

                        if (active && currentVersion === version) {
                            setAccount({ session, profile, loading: false, error: '' })
                        }
                    } catch (error) {
                        if (active && currentVersion === version) {
                            if (error.code === 'UNAUTHENTICATED') {
                                let signOutFailed = false

                                try {
                                    const result = await supabase.auth.signOut({ scope: 'local' })

                                    signOutFailed = Boolean(result.error)
                                } catch {
                                    signOutFailed = true
                                }

                                if (active && currentVersion === version) {
                                    setAccount({
                                        session: null,
                                        profile: null,
                                        loading: false,
                                        error: signOutFailed && cartCleanupFailed.current
                                            ? 'Your session expired, and this browser could not clear your saved session or booking cart.'
                                            : signOutFailed
                                                ? 'Your session expired. Sign in again; the saved session could not be cleared.'
                                                : cartCleanupFailed.current
                                                    ? 'Your session expired, but your saved booking cart could not be cleared from this browser.'
                                            : 'Your session expired. Sign in again.',
                                    })
                                }

                                return
                            }

                            setAccount({ session, profile: null, loading: false, error: error.message || 'Unable to load your account.' })
                        }
                    }
                }, 0)
            })

            subscription = listener.data.subscription
        } catch (error) {
            timer = setTimeout(() => {
                if (active) {
                    setAccount({ session: null, profile: null, loading: false, error: error.message })
                }
            }, 0)
        }

        return () => {
            active = false

            clearTimeout(timer)

            controller?.abort()

            subscription?.unsubscribe()
        }
    }, [retry])

    async function signIn(email, password) {
        const { error } = await getSupabase().auth.signInWithPassword({
            email: email.trim(),
            password,
        })

        if (error) {
            if (error.code === 'email_not_confirmed') {
                throw Object.assign(new Error('Verify your email before signing in.'), { code: 'EMAIL_UNVERIFIED' })
            }

            if (error.code === 'invalid_credentials') {
                throw new Error('Email or password is incorrect.')
            }

            throw new Error('Unable to sign in right now. Try again shortly.')
        }
    }

    async function signOut({ reauthenticate = false } = {}) {
        const userId = account.profile?.id ?? activeUserId.current
        const { error } = await getSupabase().auth.signOut({ scope: 'local' })

        if (error) {
            throw new Error('Unable to sign out. Try again.')
        }

        if (userId) {
            try {
                if (reauthenticate) clearInventoryCartForReauth(userId)
                else clearInventoryCart(userId)
                cartCleanupFailed.current = false
            } catch {
                cartCleanupFailed.current = true
                setAccount({
                    session: null,
                    profile: null,
                    loading: false,
                    error: 'You are signed out, but your saved booking cart could not be cleared from this browser.',
                })
                throw new Error('You are signed out, but your saved booking cart could not be cleared from this browser.')
            }
        }

        setAccount({ session: null, profile: null, loading: false, error: '' })
    }

    async function setDuty(isOnDuty, signal) {
        const profileId = account.profile?.id

        const result = await updateStaffDuty({
            accessToken: account.session?.access_token,
            profileId,
            isOnDuty,
            signal,
        })

        setAccount((current) => {
            if (current.profile?.id !== profileId) {
                return current
            }

            return { ...current, profile: { ...current.profile, is_on_duty: result.isOnDuty } }
        })

        return result
    }

    return (
        <AuthContext.Provider value={{ ...account, signIn, signOut, setDuty, retryProfile: () => setRetry((value) => value + 1) }}>
            {children}
        </AuthContext.Provider>
    )
}
