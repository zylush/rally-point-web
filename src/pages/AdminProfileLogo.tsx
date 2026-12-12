import { useEffect, useState } from 'react'
import { ClubBadge } from '../components/Shell'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { CLUB_LOGO_MAX_BYTES, CLUB_LOGO_SIZE } from '../lib/clubLogo'
import { stagger } from '../lib/motion'
import { PickPhotos } from './AdminPhotos'
import { SectionTitle } from './AdminProfileFields'
import { fileNote, type Run } from './adminProfileShared'

/**
 * The club's logo: what players see beside the club's name in the app header, on Find a court,
 * on the club page and on the TV board. A square picture; a club with none keeps its initials.
 * Only this club's admins can change it (the database checks that again on every save).
 */
export function LogoCard({ index, busy, run }: { index: number; busy: string | null; run: Run }) {
  const { activeClub, refresh } = useAuth()
  const [logo, setLogo] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const name = activeClub?.name ?? 'Your club'

  useEffect(() => {
    let active = true
    api.clubLogo()
      .then((url) => { if (active) setLogo(url) })
      // Without the saved logo the card still works: picking one replaces whatever is there.
      .catch(() => {})
      .finally(() => { if (active) setLoaded(true) })
    return () => { active = false }
  }, [])

  const saving = busy === 'logo'
  const megabytes = CLUB_LOGO_MAX_BYTES / (1024 * 1024)

  return (
    <section className="enter-rise card p-4 space-y-3" style={stagger(index)} aria-labelledby="profile-logo">
      <SectionTitle
        id="profile-logo"
        hint={`A square PNG, JPEG or WebP picture. It is cropped to a square around its centre and shrunk to ${CLUB_LOGO_SIZE} px, always under ${megabytes} MB. Without a logo, players see your club's initials.`}
      >
        Club logo
      </SectionTitle>
      <div className="flex items-center gap-3">
        <ClubBadge name={name} size="large" logoUrl={logo} />
        <p className="text-sm text-slate-600">
          {!loaded ? 'Loading…' : logo ? 'This is how your logo looks in the app.' : 'No logo yet. Players see your initials.'}
        </p>
      </div>
      {saving ? <p className="text-sm font-semibold text-brand-800" role="status">Saving the logo…</p> : null}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <PickPhotos
          label={logo ? 'Change logo' : 'Upload logo'}
          disabled={busy !== null}
          onPick={(files) => void run('logo', async () => {
            const result = await api.setClubLogo(files[0])
            setLogo(result.url)
            void refresh()
            return fileNote(result)
          }, 'Logo saved. Players see it now.')}
        />
        {logo ? (
          <button
            type="button"
            className="btn-secondary text-sm"
            disabled={busy !== null}
            onClick={() => {
              if (!window.confirm('Remove your logo? Players will see your initials instead.')) return
              void run('logo', async () => {
                const result = await api.removeClubLogo()
                setLogo(null)
                void refresh()
                return fileNote(result)
              }, 'Logo removed')
            }}
          >
            Remove logo
          </button>
        ) : null}
      </div>
    </section>
  )
}
