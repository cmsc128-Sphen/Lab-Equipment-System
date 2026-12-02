
import { useCallback, useEffect, useState } from 'react'

import { useAuth } from '../../auth/AuthContext.js'
import { getIdToken } from '../../auth/getIdToken.js'
import { getItems } from '../../data/items.js'
import { createRequestSubmitter } from '../../services/bookingRequests.js'
import { toBookingItem } from '../../data/inventoryClient.js'
import {
    BOOKING_DRAFT_READ_ERROR,
    clearBookingDraft,
    readBookingDraft,
    readInventoryCart,
    writeBookingDraft,
    writeInventoryCart,
} from '../inventoryCart.js'

import BookingPage from './BookingPage.jsx'

const submitRequest = createRequestSubmitter({
    endpoint: '/api/bookings',
    getAccessToken: getIdToken,
})

const SAVE_DRAFT_NOTE = "This browser couldn't save your draft. Keep this tab open until you see a reference number; closing it will lose your entries."

export default function StudentBookingRoute() {
    const { profile, signOut } = useAuth()

    // Remount the booking content when the authenticated profile changes.
    return (
        <StudentBookingContent
            key={profile.id}
            profile={profile}
            signOut={signOut}
        />
    )
}

function StudentBookingContent({ profile, signOut }) {
    const [draft] = useState(() => {
        try {
            return { savedForm: readBookingDraft(profile.id), error: '' }
        } catch (error) {
            return { savedForm: null, error: error.message }
        }
    })
    const [draftUnreadable, setDraftUnreadable] = useState(draft.error === BOOKING_DRAFT_READ_ERROR)
    // Blocked or missing storage throws browser text; show the actionable note instead.
    const [draftNote, setDraftNote] = useState(draft.error && !draftUnreadable ? SAVE_DRAFT_NOTE : '')
    const [inventoryVersion, setInventoryVersion] = useState(0)
    const [inventoryStatus, setInventoryStatus] = useState('loading')

    const saveForm = useCallback((form, submissionKey, attempt) => {
        if (draftUnreadable) return false

        try {
            if (form) {
                const { subject, purpose, purposeOther, borrowDate, returnDate } = form
                writeBookingDraft(profile.id, {
                    form: { subject, purpose, purposeOther, borrowDate, returnDate },
                    submissionKey,
                    attempt: attempt ?? null,
                })
            } else {
                clearBookingDraft(profile.id)
            }
            setDraftNote('')
            return true
        } catch {
            setDraftNote(SAVE_DRAFT_NOTE)
            return false
        }
    }, [draftUnreadable, profile.id])

    const reloadInventory = useCallback(
        () => {
            // Mark the retry before the booking page can see the previous failure.
            setInventoryStatus('loading')
            setInventoryVersion((version) => version + 1)
        },
        []
    )

    // Signing out sends the student to login.
    const signInAgain = useCallback(() => {
        signOut({ reauthenticate: true }).catch(() => {
            setDraftNote('Unable to sign out. Try Sign in again. Your saved request is kept.')
        })
    }, [signOut])

    const [inventory, setInventory] = useState([])
    const [inventoryNote, setInventoryNote] = useState('Loading inventory…')

    function loadCart(userId) {
        try {
            return {
                userId,
                items: readInventoryCart(userId),
                error: '',
            }
        } catch (error) {
            return {
                userId,
                items: [],
                error: error.message,
            }
        }
    }

    // Load only the cart belonging to this authenticated profile.
    const [cart, setCart] = useState(() => loadCart(profile.id))
    const activeCart = cart.userId === profile.id
        ? cart
        : { userId: profile.id, items: [], error: '' }

    const [cartError, setCartError] = useState(activeCart.error)

    function discardDraft() {
        try {
            clearBookingDraft(profile.id)
            setDraftUnreadable(false)
            writeInventoryCart(profile.id, [])
            setCart({ userId: profile.id, items: [], error: '' })
            setCartError('')
            setDraftNote('')
        } catch {
            setDraftNote(SAVE_DRAFT_NOTE)
        }
    }

    const saveDraft = useCallback((items) => {
        if (activeCart.error) return

        try {
            writeInventoryCart(profile.id, items)
        } catch (error) {
            setCartError(error.message)
        }
    }, [activeCart.error, profile.id])

    useEffect(() => {
        let active = true
        const controller = new AbortController()

        getItems({ signal: controller.signal })
            .then(({ items }) => {
                if (!active) return

                setInventory(items.map(toBookingItem))
                setInventoryStatus('loaded')
                setInventoryNote(
                    items.length
                        ? ''
                        : 'No active inventory items are available.'
                )
            })
            .catch((error) => {
                if (!active) return

                setInventoryNote(error.message)
                setInventoryStatus('failed')
            })

        return () => {
            active = false
            controller.abort()
        }
    }, [inventoryVersion])

    if (cart.userId !== profile.id) {
        return (
            <main className="auth-loading" role="status">
                Loading your booking cart…
            </main>
        )
    }

    return (
        <div className="booking-app student-booking-page">
            <BookingPage
                key={profile.id}
                borrower={{ studentId: profile.id_number }}
                initialItems={cart.items}
                onDraftChange={saveDraft}
                savedForm={draft.savedForm}
                onFormChange={saveForm}
                onDiscardDraft={discardDraft}
                onStockChanged={reloadInventory}
                onSignIn={signInAgain}
                submitRequest={submitRequest}
                draftUnreadable={draftUnreadable}
                draftNote={[cartError, draftUnreadable && draft.error, draftNote].filter(Boolean).join(' ')}
                inventory={inventory}
                inventoryStatus={inventoryStatus}
                inventoryNote={inventoryNote}
            />
        </div>
    )
}
