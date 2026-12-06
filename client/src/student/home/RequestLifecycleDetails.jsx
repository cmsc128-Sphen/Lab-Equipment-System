import { activityDate, checkoutDate, itemActivity, quantityLabel, returnSummary } from './requestActivity.js'

import { formatStudentDate } from '../../services/studentRequests.js'

import { RequestStatus } from './StudentRequestList.jsx'

import MissingEquipment from '../../components/MissingEquipment.jsx'

export default function RequestLifecycleDetails({ request, onRefresh }) {
    const activity = request.activity

    return <section className="student-dashboard-panel student-request-detail student-lifecycle-detail">
        <div className="student-request-detail-heading">
            <h2>Borrowing and return details</h2>
            <button className="student-secondary-link" type="button" onClick={onRefresh}>Refresh request</button>
            <RequestStatus request={request} />
        </div>
        <dl className="student-request-fields">
            <div><dt>Checked out</dt><dd>{activityDate(checkoutDate(request))}</dd></div>
            <div><dt>Expected return</dt><dd>{formatStudentDate(request.returnDate)}</dd></div>
            <div><dt>Latest verified return</dt><dd>{activity.latestReturnAt ? activityDate(activity.latestReturnAt) : 'Not yet returned'}</dd></div>
        </dl>
        <div className="student-request-table-wrap">
            <table className="student-request-table student-lifecycle-table">
                <thead><tr><th>Item</th><th>Issued</th><th>Good returned</th><th>Damaged returned</th><th>Outstanding</th><th>Item progress</th><th>Usage / disposal</th></tr></thead>
                <tbody>{request.items.map((item) => {
                    const { fulfillment: line, usage } = itemActivity(request, item)

                    const quantity = (value) => quantityLabel(value, item.unit)

                    return <tr key={item.id}>
                        <td><strong>{item.name}</strong></td>
                        <td>{line ? quantity(line.qty_issued) : 'Not recorded'}</td>
                        <td>{line?.is_returnable ? quantity(line.qty_returned_good) : 'Not returnable'}</td>
                        <td>{line?.is_returnable ? quantity(line.qty_returned_damaged) : 'Not applicable'}</td>
                        <td>{line?.is_returnable ? <>{quantity(line.qty_outstanding)}{line.qty_loss_resolved > 0 && <span>{quantity(line.qty_loss_resolved)} loss resolved</span>}</> : 'Not applicable'}</td>
                        <td>{!line ? 'Checkout details unavailable' : line.is_returnable
                            ? line.qty_outstanding > 0 ? line.qty_returned_good + line.qty_returned_damaged > 0 ? 'Partially returned' : 'Outstanding'
                                : line.qty_loss_resolved > 0 ? 'Resolved with loss' : line.qty_issued > 0 ? 'Fully returned' : 'Not issued'
                            : usage ? 'Reconciled' : item.type === 'chemical' && line.qty_issued > 0 ? 'Usage pending' : 'No return required'}</td>
                        <td>{usage ? <>{quantity(usage.used)} used<span>{quantity(usage.discarded)} discarded</span></> : item.type === 'chemical' && line?.qty_issued > 0 ? 'Not yet reconciled' : 'Not applicable'}</td>
                    </tr>
                })}</tbody>
            </table>
        </div>
        <div className="student-receipt-notice student-return-summary" role="status">
            {returnSummary(request).map((text, index) => <p key={index}>{text}</p>)}
            {request.statusKey === 'return_pending' && <p>Staff inspection is pending. Quantities remain outstanding until verified.</p>}
        </div>
        <section className="student-inspection-history" aria-label="Inspection history">
            <h3>Inspection history</h3>
            <ol>
                {checkoutDate(request) && <li><time>{activityDate(checkoutDate(request))}</time> — Checked out by lab staff</li>}
                {[...activity.inspections].reverse().map((inspection) => <li key={inspection.id}>
                    <time>{activityDate(inspection.created_at)}</time> — Return {inspection.return_request.return_no} inspected by lab staff
                    {inspection.notes && <p>{inspection.notes}</p>}
                    <ul>{inspection.items.map((line) => <li key={line.return_item_id}>
                        {quantityLabel(line.qty_good, line.unit)} good; {quantityLabel(line.qty_damaged, line.unit)} damaged; {quantityLabel(line.qty_not_received, line.unit)} not received
                        {line.notes && <span> — {line.notes}</span>}
                    </li>)}</ul>
                </li>)}
            </ol>
            {!activity.inspections.length && <p>No returns have been inspected yet.</p>}
            {activity.historyTruncated && <p>Showing the latest 50 inspections. Balances include all verified returns.</p>}
        </section>
        <MissingEquipment key={`${request.id}:${request.updatedAt}`} record={request} staff={false} />
    </section>
}
