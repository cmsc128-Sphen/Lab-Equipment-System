import { useEffect, useState } from 'react'

import { Link } from 'react-router'

import { getIdToken } from '../../auth/getIdToken.js'
import { createStudentRequestClient, formatStudentDate, summarizeItems } from '../../services/studentRequests.js'
import './studentHome.css'

const requestClient = createStudentRequestClient({ getAccessToken: getIdToken })

const emptySummary = {
  pendingRequests: 0,
  readyRequests: 0,
  borrowedItems: 0,
  overdueItems: 0,
}

const metrics = [
  { key: 'pendingRequests', title: 'Pending requests', note: 'Waiting for staff review' },
  { key: 'readyRequests', title: 'Ready for pickup', note: 'Collect from the laboratory' },
  { key: 'borrowedItems', title: 'Borrowed items', note: 'Reusable pieces still outstanding' },
  { key: 'overdueItems', title: 'Overdue items', note: 'Outstanding pieces past their return date' },
]

function RequestStatus({ request }) {
  return (
    <span className={`student-request-status ${request.statusKey}`}>
      <span aria-hidden="true">ⓘ</span>
      {request.status}
    </span>
  )
}

export default function StudentHome({ profile }) {
  const [summary, setSummary] = useState(emptySummary)
  const [summaryLoading, setSummaryLoading] = useState(true)
  const [summaryError, setSummaryError] = useState('')
  const [recent, setRecent] = useState([])
  const [itemsByRequest, setItemsByRequest] = useState({})
  const [requestsLoading, setRequestsLoading] = useState(true)
  const [requestsError, setRequestsError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    let active = true

    requestClient.loadSummary({ signal: controller.signal })
      .then((result) => {
        if (active) setSummary(result)
      })
      .catch((error) => {
        if (active && !controller.signal.aborted) setSummaryError(error.message)
      })
      .finally(() => {
        if (active) setSummaryLoading(false)
      })

    requestClient.loadPage(1, { signal: controller.signal })
      .then(async ({ requests }) => {
        if (!active) return
        const latest = requests.slice(0, 3)
        setRecent(latest)
        setRequestsLoading(false)

        const results = await Promise.allSettled(
          latest.map((request) => requestClient.loadDetail(request.id, { signal: controller.signal })),
        )
        if (!active || controller.signal.aborted) return

        const nextItems = {}
        results.forEach((result, index) => {
          if (result.status === 'fulfilled') {
            nextItems[latest[index].id] = result.value.items
          }
        })
        setItemsByRequest(nextItems)
        if (results.some((result) => result.status === 'rejected')) {
          setRequestsError('Some item details could not be loaded. Open a request to retry.')
        }
      })
      .catch((error) => {
        if (active && !controller.signal.aborted) setRequestsError(error.message)
      })
      .finally(() => {
        if (active) setRequestsLoading(false)
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [])

  const givenName = profile.first_name?.trim() || 'student'

  return (
    <main className="student-dashboard">
      <header className="student-dashboard-heading">
        <h1>Welcome back, {givenName}</h1>
        <p>Browse laboratory supplies, prepare a request and keep track of your borrowed equipment.</p>
      </header>

      <section className="student-metrics" aria-label="Request summary">
        {metrics.map((metric) => (
          <article className="student-metric-card" key={metric.key}>
            <strong aria-live="polite">
              {summaryLoading ? '—' : summaryError ? '—' : summary[metric.key]}
            </strong>
            <h2>{metric.title}</h2>
            <p>{summaryError ? 'Summary could not be loaded' : metric.note}</p>
          </article>
        ))}
      </section>
      {summaryError && <p className="student-dashboard-error" role="alert">{summaryError}</p>}

      <section className="student-dashboard-panel student-dashboard-actions" aria-labelledby="student-actions-title">
        <h2 id="student-actions-title">What would you like to do?</h2>
        <div className="student-dashboard-buttons">
          <Link className="student-primary-link" to="/inventory/students">Browse inventory</Link>
          <Link className="student-secondary-link" to="/student/requests">View my requests</Link>
        </div>
        <p>A submitted request still needs staff approval before pickup.</p>
      </section>

      <section className="student-dashboard-panel student-recent-panel" aria-labelledby="student-recent-title">
        <div className="student-section-heading">
          <h2 id="student-recent-title">Recent requests</h2>
          <Link to="/student/requests">See all activity</Link>
        </div>
        {requestsError && <p className="student-dashboard-error" role="alert">{requestsError}</p>}
        <div className="student-request-table-wrap">
          <table className="student-request-table">
            <thead>
              <tr>
                <th scope="col">Request</th>
                <th scope="col">Items</th>
                <th scope="col">Pickup date</th>
                <th scope="col">Status</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {recent.map((request) => (
                <tr key={request.id}>
                  <td>
                    <strong>{request.reference}</strong>
                    <span>{request.subject}</span>
                  </td>
                  <td>
                    {Object.hasOwn(itemsByRequest, request.id)
                      ? summarizeItems(itemsByRequest[request.id])
                      : requestsError ? 'Items unavailable' : 'Loading items…'}
                  </td>
                  <td>{formatStudentDate(request.borrowDate)}</td>
                  <td><RequestStatus request={request} /></td>
                  <td><Link className="student-view-request" to={`/student/requests/${encodeURIComponent(request.id)}`}>View details</Link></td>
                </tr>
              ))}
              {requestsLoading && recent.length === 0 && (
                <tr><td colSpan="5"><span role="status">Loading your recent requests…</span></td></tr>
              )}
              {!requestsLoading && !requestsError && recent.length === 0 && (
                <tr><td className="student-empty-cell" colSpan="5">You have not submitted any requests yet.</td></tr>
              )}
              {!requestsLoading && requestsError && recent.length === 0 && (
                <tr><td className="student-empty-cell" colSpan="5">Recent requests could not be loaded.</td></tr>
              )}
            </tbody>
          </table>
        </div>
        <Link className="student-see-all-link" to="/student/requests">See all activity in My requests.</Link>
      </section>
    </main>
  )
}
