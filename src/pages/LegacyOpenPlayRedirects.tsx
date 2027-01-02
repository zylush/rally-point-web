import { Navigate, useParams } from 'react-router-dom'

/** Old #100 share link /clubs/:slug/open/:openPlayId -> staging share page /clubs/:slug/open-play/:openPlayId. */
export function LegacyOpenPlayShareRedirect() {
  const { slug = '', openPlayId = '' } = useParams()
  return <Navigate to={`/clubs/${encodeURIComponent(slug)}/open-play/${encodeURIComponent(openPlayId)}`} replace />
}

/** Old #100 club open play list /clubs/:slug/open -> the open play directory filtered to that club. */
export function LegacyClubOpenPlayRedirect() {
  const { slug = '' } = useParams()
  return <Navigate to={`/open-play?club=${encodeURIComponent(slug)}`} replace />
}

/** Old #100 member join page /member/open/:openPlayId -> the member open play list. */
export function LegacyMemberOpenPlayRedirect() {
  return <Navigate to="/member/open" replace />
}
