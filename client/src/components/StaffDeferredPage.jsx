import { Link } from 'react-router'

export default function StaffDeferredPage({ title, task, description }) {
    return (
        <main className="staff-deferred-page">
            <p className="staff-deferred-eyebrow">STAFF WORKSPACE</p>
            <h1>{title}</h1>
            <p>{description}</p>
            <p>
                This destination is deferred to {task}; it is not connected to a live workflow yet.
            </p>
            <Link to="/inventory/admin">Go to booking review</Link>
        </main>
    )
}
