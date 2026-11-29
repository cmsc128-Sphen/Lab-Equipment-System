import { useEffect, useState } from 'react'

import { Link, useNavigate, useParams } from 'react-router'

import { getIdToken } from '../../auth/getIdToken.js'
import { createStudentRequestClient, formatStudentDate } from '../../services/studentRequests.js'
import './studentHome.css'

const requestClient = createStudentRequestClient({ getAccessToken: getIdToken })
const PAGE_LIMIT = 20

function RequestStatus({ request }) {
  return <span className={`student-request-status ${request.statusKey}`}>{request.status}</span>
}

function RequestList() {
  const [result, setResult] = useState(null)
  const [page, setPage] = useState(1)
  const navigate = useNavigate()
  const pageResult = result?.page === page ? result : null
  const requests = pageResult?.requests ?? []
  const total = pageResult?.total ?? 0
  const error = pageResult?.error ?? ''
  const loading = pageResult === null
  const totalPages = Math.max(1, Math.ceil(total / PAGE_LIMIT))

  useEffect(() => {
    const controller = new AbortController()

    requestClient.loadPage(page, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return
        setResult({ ...result, error: '' })
      })
      .catch((loadError) => {
        if (!controller.signal.aborted) {
          setResult({ page, requests: [], total: 0, error: loadError.message })
        }
      })

    return () => controller.abort()
  }, [page])

  return (
    <>
      <div className="student-dashboard-heading">
        <h1>My requests</h1>
        <p>Review the requests you have submitted and their latest saved status.</p>
      </div>
      <section className="student-dashboard-panel student-requests-list" aria-labelledby="my-requests-title">
        <div className="student-section-heading">
          <h2 id="my-requests-title">Request activity</h2>
          <span>{total} total</span>
        </div>
        {error && <p className="student-dashboard-error" role="alert">{error}</p>}
        <div className="student-request-table-wrap">
          <table className="student-request-table">
            <thead>
              <tr>
                <th scope="col">Request</th>
                <th scope="col">Pickup date</th>
                <th scope="col">Return date</th>
                <th scope="col">Status</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {requests.map((request) => (
                <tr key={request.id}>
                  <td><strong>{request.reference}</strong><span>{request.subject}</span></td>
                  <td>{formatStudentDate(request.borrowDate)}</td>
                  <td>{formatStudentDate(request.returnDate)}</td>
                  <td><RequestStatus request={request} /></td>
                  <td>
                    <button className="student-view-request" type="button" onClick={() => navigate(`/student/requests/${encodeURIComponent(request.id)}`)}>
                      View details
                    </button>
                  </td>
                </tr>
              ))}
              {loading && requests.length === 0 && <tr><td colSpan="5"><span role="status">Loading your requests…</span></td></tr>}
              {!loading && !error && requests.length === 0 && <tr><td className="student-empty-cell" colSpan="5">You have not submitted any requests yet.</td></tr>}
              {error && requests.length === 0 && !loading && <tr><td className="student-empty-cell" colSpan="5">Your requests could not be loaded.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="student-request-pagination">
          <span>Showing {total ? (page - 1) * PAGE_LIMIT + 1 : 0}–{Math.min(page * PAGE_LIMIT, total)} of {total}</span>
          <div>
            <button type="button" aria-label="Previous requests page" disabled={loading || page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))}>‹</button>
            <span>{page} / {totalPages}</span>
            <button type="button" aria-label="Next requests page" disabled={loading || page >= totalPages} onClick={() => setPage((current) => Math.min(totalPages, current + 1))}>›</button>
          </div>
        </div>
      </section>
      <Link className="student-back-home" to="/student/home">Back to Home</Link>
    </>
  )
}

function RequestDetail({ requestId }) {
  const [result, setResult] = useState(null)
  const currentResult = result?.id === requestId ? result : null
  const request = currentResult?.request ?? null
  const error = currentResult?.error ?? ''
  const loading = currentResult === null

  useEffect(() => {
    const controller = new AbortController()

    requestClient.loadDetail(requestId, { signal: controller.signal })
      .then((detail) => {
        if (!controller.signal.aborted) setResult({ id: requestId, request: detail, error: '' })
      })
      .catch((loadError) => {
        if (!controller.signal.aborted) setResult({ id: requestId, request: null, error: loadError.message })
      })

    return () => controller.abort()
  }, [requestId])

  if (loading) return <main className="student-dashboard"><p role="status">Loading request details…</p></main>

  return (
    <main className="student-dashboard">
      <Link className="student-back-home" to="/student/requests">‹ Back to My requests</Link>
      {error && <p className="student-dashboard-error" role="alert">{error}</p>}
      {request && (
        <>
          <div className="student-dashboard-heading">
            <h1>Request {request.reference}</h1>
            <p>{request.subject}</p>
          </div>
          <section className="student-dashboard-panel student-request-detail">
            <div className="student-request-detail-heading">
              <h2>Request details</h2>
              <RequestStatus request={request} />
            </div>
            <dl className="student-request-fields">
              <div><dt>Pickup date</dt><dd>{formatStudentDate(request.borrowDate)}</dd></div>
              <div><dt>Expected return</dt><dd>{formatStudentDate(request.returnDate)}</dd></div>
              <div><dt>Submitted</dt><dd>{formatStudentDate(request.createdAt.slice(0, 10))}</dd></div>
              <div><dt>Purpose</dt><dd>{request.purpose}</dd></div>
              {request.staffNotes && <div><dt>Staff notes</dt><dd>{request.staffNotes}</dd></div>}
              {request.denialReason && <div><dt>Decision note</dt><dd>{request.denialReason}</dd></div>}
            </dl>
            <h3>Requested items</h3>
            <div className="student-request-table-wrap">
              <table className="student-request-table">
                <thead><tr><th scope="col">Item</th><th scope="col">Requested</th><th scope="col">Approved</th><th scope="col">Unit</th></tr></thead>
                <tbody>
                  {request.items.map((item) => (
                    <tr key={item.id}>
                      <td><strong>{item.name}</strong>{item.remark && <span>{item.remark}</span>}</td>
                      <td>{item.requested}</td>
                      <td>{item.approved}</td>
                      <td>{item.unit}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </main>
  )
}

export default function StudentRequests() {
  const { requestId } = useParams()
  return requestId ? <RequestDetail requestId={requestId} /> : <main className="student-dashboard"><RequestList /></main>
}
