import { useEffect, useRef } from 'react'

export default function InventoryDialog({ title, onClose, busy = false, children, wide = false }) {
    const dialog = useRef(null)

    useEffect(() => {
        const element = dialog.current

        element.showModal()

        return () => element.close()
    }, [])

    return <dialog ref={dialog} className={`ai-modal ai-dialog ${wide ? 'ai-dialog-wide' : ''}`}
        aria-label={title} onCancel={(event) => { event.preventDefault(); if (!busy) onClose() }}
        onClick={(event) => { if (event.target === event.currentTarget && !busy) {
            const bounds = event.currentTarget.getBoundingClientRect()

            if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose()
        } }}>
        <h2>{title}</h2>
        {children}
    </dialog>
}
