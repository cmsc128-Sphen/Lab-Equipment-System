import { activityDate, activityStatus, checkoutDate, itemActivity, quantityLabel } from '../student/home/requestActivity.js'

import { formatStudentDate } from '../services/studentRequests.js'

export function StaffStatus({ record }) {
    const status = activityStatus(record)

    return <span className={`staff-history-status ${status.key}`}>{status.label}</span>
}

export function RecordFields({ record }) {
    return <dl className="staff-record-fields">
        <div><dt>Student name</dt><dd>{record.borrower.name}</dd></div>
        <div><dt>Student number</dt><dd>{record.borrower.id_number}</dd></div>
        <div><dt>Email address</dt><dd>{record.borrower.email}</dd></div>
        <div><dt>Course / purpose</dt><dd>{record.subject}<span>{record.purpose}</span></dd></div>
        <div><dt>Checked out</dt><dd>{activityDate(checkoutDate(record))}</dd></div>
        <div><dt>Expected return</dt><dd>{formatStudentDate(record.returnDate)}</dd></div>
        <div><dt>Latest verified return</dt><dd>{record.activity?.latestReturnAt ? activityDate(record.activity.latestReturnAt) : 'Not yet returned'}</dd></div>
    </dl>
}

export function RecordItems({ record }) {
    const issued = Boolean(record.activity)

    return <div className="staff-history-scroll"><table className="staff-history-table">
        <thead><tr><th>Item</th><th>{issued ? 'Issued' : 'Requested'}</th><th>{issued ? 'Good returned' : 'Approved'}</th>
            {issued && <><th>Damaged returned</th><th>Outstanding</th><th>Used / discarded</th></>}</tr></thead>
        <tbody>{record.items.map((item) => {
            const { fulfillment: line, usage } = itemActivity(record, item)

            const show = (amount) => quantityLabel(amount, item.unit)

            return <tr key={item.id}>
                <td><strong>{item.name}</strong></td>
                <td>{issued ? line ? show(line.qty_issued) : 'Not recorded' : show(item.quantity)}</td>
                <td>{issued ? line?.is_returnable ? show(line.qty_returned_good) : 'Not returnable' : show(item.approved * 100)}</td>
                {issued && <>
                    <td>{line?.is_returnable ? show(line.qty_returned_damaged) : 'Not applicable'}</td>
                    <td>{line?.is_returnable ? <>{show(line.qty_outstanding)}{line.qty_loss_resolved > 0 && <span>{show(line.qty_loss_resolved)} loss resolved</span>}</> : 'Not applicable'}</td>
                    <td>{usage ? <>{show(usage.used)} used<span>{show(usage.discarded)} discarded</span></> : item.type === 'chemical' && line?.qty_issued > 0 ? 'Not yet reconciled' : 'Not applicable'}</td>
                </>}
            </tr>
        })}</tbody>
    </table></div>
}

export function StaffReadError({ error, onRetry, onSignIn }) {
    return <div className="staff-history-feedback">
        <p role="alert">{error.message}</p>
        <button type="button" className="staff-history-button" onClick={error.code === 'UNAUTHENTICATED' ? onSignIn : onRetry}>
            {error.code === 'UNAUTHENTICATED' ? 'Sign in again' : 'Try again'}
        </button>
    </div>
}

export function HistoryPagination({ page, total, limit, loading, onPage }) {
    const pages = Math.max(1, Math.ceil(total / limit))

    return <div className="staff-history-pagination">
        <span>{loading ? 'Loading records…' : `Page ${page} of ${pages} · ${total} records`}</span>
        <div><button className="staff-history-button" type="button" aria-label="Previous page" disabled={loading || page <= 1} onClick={() => onPage(page - 1)}>‹</button>
            <span aria-current="page">{page}</span>
            <button className="staff-history-button" type="button" aria-label="Next page" disabled={loading || page >= pages} onClick={() => onPage(page + 1)}>›</button></div>
    </div>
}
