import { useRef, useState, type FormEvent } from 'react'
import { User } from 'lucide-react'
import { api } from '../lib/api'
import { MAX_CLUB_COACHES, cleanText, coachProblem } from '../lib/clubProfile'
import { focusById, useFocusFirstField, useInlineForm } from '../lib/formFocus'
import { stagger } from '../lib/motion'
import type { ClubCoach, ClubCoachInput } from '../types'
import { peso } from '../types'
import { PickPhotos } from './AdminPhotos'
import { ActiveToggle, FormButtons, ManageRow, SectionTitle, TextArea, TextField } from './AdminProfileFields'
import { asNumber, fileNote, linkStyle, removeStyle, type Run } from './adminProfileShared'

export function CoachesCard({ index, coaches, busy, run }: { index: number; coaches: ClubCoach[]; busy: string | null; run: Run }) {
  const { editing, open, close } = useInlineForm()
  return (
    <section className="enter-rise card p-4 space-y-3" style={stagger(index)} aria-labelledby="profile-coaches">
      <SectionTitle id="profile-coaches" hint="Only show a coach’s phone number, link or photo if the coach agreed to share it publicly.">
        Coaches
      </SectionTitle>
      {coaches.length === 0 ? <p className="text-body text-slate-600">No coaches listed yet.</p> : null}
      <ul className="divide-y divide-line border-y border-line empty:hidden">
        {coaches.map((coach) => (
          <li key={coach.id}>
            {editing === coach.id ? (
              <CoachForm
                coach={coach}
                saving={busy === `coach:${coach.id}`}
                onCancel={close}
                onSave={async (input) => {
                  if (await run(`coach:${coach.id}`, () => api.upsertClubCoach(input), `${input.full_name.trim()} saved`)) close()
                }}
              />
            ) : (
              <CoachRow coach={coach} busy={busy} run={run} onEdit={() => open(coach.id, `coach-${coach.id}-edit`, 'profile-coaches')} />
            )}
          </li>
        ))}
      </ul>
      {editing === 'new' ? (
        <div className="border-b border-line">
          <CoachForm
            saving={busy === 'coach:new'}
            onCancel={close}
            onSave={async (input) => {
              if (await run('coach:new', () => api.upsertClubCoach(input), `${input.full_name.trim()} added`)) close()
            }}
          />
        </div>
      ) : coaches.length < MAX_CLUB_COACHES ? (
        <button type="button" id="coach-add" className="btn-secondary" onClick={() => open('new', 'coach-add', 'profile-coaches')}>
          Add a coach
        </button>
      ) : (
        <p className="text-body text-slate-600">You have the most coaches allowed ({MAX_CLUB_COACHES}). Remove one to add another.</p>
      )}
    </section>
  )
}

/** A coach on one line (two on a phone). The photo and the coach's sign-in open below the line when asked for. */
function CoachRow({ coach, busy, run, onEdit }: { coach: ClubCoach; busy: string | null; run: Run; onEdit: () => void }) {
  const [panel, setPanel] = useState<'photo' | 'sign-in' | null>(null)
  const toggle = (next: 'photo' | 'sign-in') => setPanel(panel === next ? null : next)
  const picker = (
    <PickPhotos
      label={coach.photo_url ? 'Change photo' : 'Add photo'}
      asLink={!coach.photo_url}
      disabled={busy !== null}
      onPick={(files) => void run(`coach-photo:${coach.id}`, async () => fileNote(await api.setClubCoachPhoto(coach.id, files[0])), 'Photo saved')}
    />
  )
  return (
    <>
      <ManageRow
        media={coach.photo_url ? (
          <img src={coach.photo_url} alt={`Photo of ${coach.full_name}`} className="size-12 shrink-0 rounded-full object-cover" loading="lazy" />
        ) : (
          <span aria-hidden className="grid size-12 shrink-0 place-items-center rounded-full bg-slate-100 text-muted"><User size={22} /></span>
        )}
        title={coach.full_name}
        shown={coach.is_active}
        meta={[coach.hourly_rate != null ? `${peso(coach.hourly_rate)} per hour` : null, coach.headline]}
      >
        <button type="button" id={`coach-${coach.id}-edit`} className={linkStyle} onClick={onEdit} aria-label={`Edit ${coach.full_name}`}>
          Edit
        </button>
        {coach.photo_url ? (
          <button type="button" className={linkStyle} aria-expanded={panel === 'photo'} onClick={() => toggle('photo')}>
            Photo
          </button>
        ) : picker}
        <button type="button" id={`coach-${coach.id}-sign-in`} className={linkStyle} aria-expanded={panel === 'sign-in'} onClick={() => toggle('sign-in')}>
          {coach.account_user_id ? 'Sign-in linked' : 'Link sign-in'}
        </button>
        <button type="button" className={removeStyle} disabled={busy !== null}
          onClick={() => {
            if (!window.confirm(`Remove ${coach.full_name} from your coaches?`)) return
            void run(`coach:${coach.id}`, async () => fileNote(await api.removeClubCoach(coach.id)), `${coach.full_name} removed`)
              .then((ok) => ok && focusById('profile-coaches'))
          }}
          aria-label={`Remove ${coach.full_name}`}>
          Remove
        </button>
      </ManageRow>
      {busy === `coach-photo:${coach.id}` ? <p className="text-body font-semibold text-brand-800" role="status">Saving the photo…</p> : null}
      {panel === 'photo' && coach.photo_url ? (
        <div className="action-row pb-3">
          {picker}
          <button type="button" className="btn-secondary" disabled={busy !== null}
            onClick={() => {
              if (!window.confirm(`Remove the photo of ${coach.full_name}?`)) return
              void run(`coach-photo:${coach.id}`, async () => fileNote(await api.setClubCoachPhoto(coach.id, null)), 'Photo removed')
                .then((ok) => ok && focusById(`coach-${coach.id}-edit`))
            }}>
            Remove photo
          </button>
        </div>
      ) : null}
      {panel === 'sign-in' ? (
        <CoachAccountLink
          coach={coach}
          busy={busy}
          run={run}
          onDone={() => {
            setPanel(null)
            focusById(`coach-${coach.id}-sign-in`)
          }}
        />
      ) : null}
    </>
  )
}

/** Links a coach's own sign-in. With none linked the form shows at once; `onDone` closes the panel. */
function CoachAccountLink({ coach, busy, run, onDone }: { coach: ClubCoach; busy: string | null; run: Run; onDone: () => void }) {
  const [changing, setChanging] = useState(false)
  const [email, setEmail] = useState<string | null>('')
  const saving = busy === `coach-account:${coach.id}`

  if (coach.account_user_id && !changing) {
    return (
      <div className="space-y-2 pb-3">
        <p className="text-body text-slate-700">This coach can sign in and answer lesson requests.</p>
        <div className="action-row">
          <button type="button" className="btn-secondary" disabled={busy !== null} onClick={() => setChanging(true)}>
            Change linked account
          </button>
          <button type="button" className="btn-compact btn-compact-danger" disabled={busy !== null}
            onClick={() => {
              if (!window.confirm(`Remove coach sign-in access for ${coach.full_name}?`)) return
              void run(`coach-account:${coach.id}`, () => api.linkClubCoachAccount(coach.id, null), 'Coach sign-in unlinked')
                .then((ok) => ok && onDone())
            }}>
            Unlink account
          </button>
        </div>
      </div>
    )
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    const address = email?.trim() ?? ''
    if (!address) return
    void run(`coach-account:${coach.id}`, () => api.linkClubCoachAccount(coach.id, address), 'Coach sign-in linked')
      .then((ok) => {
        if (ok) onDone()
      })
  }

  return (
    <form className="form-panel max-w-[480px] space-y-2 pb-3" onSubmit={submit} aria-label={`Link sign-in for ${coach.full_name}`}>
      <TextField id={`coach-${coach.id}-account-email`} label="Coach's confirmed sign-up email"
        value={email} onChange={setEmail} type="email" max={254} required />
      <p className="text-body text-slate-600">The coach must sign up and confirm this email before you link it.</p>
      <div className="action-row">
        <button type="submit" className="btn-primary max-sm:flex-1" disabled={saving || busy !== null}>
          {saving ? 'Linking…' : 'Link account'}
        </button>
        <button type="button" className="btn-secondary" disabled={busy !== null} onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  )
}

function CoachForm({
  coach, saving, onCancel, onSave,
}: {
  coach?: ClubCoach
  saving: boolean
  onCancel: () => void
  onSave: (input: ClubCoachInput) => Promise<void>
}) {
  const [fullName, setFullName] = useState<string | null>(coach?.full_name ?? '')
  const [headline, setHeadline] = useState<string | null>(coach?.headline ?? '')
  const [bio, setBio] = useState<string | null>(coach?.bio ?? '')
  const [rate, setRate] = useState<string | null>(coach?.hourly_rate != null ? String(coach.hourly_rate) : '')
  const [phone, setPhone] = useState<string | null>(coach?.contact_phone ?? '')
  const [link, setLink] = useState<string | null>(coach?.contact_url ?? '')
  const [active, setActive] = useState(coach?.is_active ?? true)
  const [problem, setProblem] = useState<string | null>(null)
  const prefix = coach ? `coach-${coach.id}` : 'coach-new'
  const formRef = useRef<HTMLFormElement>(null)
  useFocusFirstField(formRef)

  function submit(event: FormEvent) {
    event.preventDefault()
    const input: ClubCoachInput = {
      id: coach?.id,
      full_name: fullName ?? '',
      headline: cleanText(headline),
      bio: cleanText(bio),
      hourly_rate: asNumber(rate),
      contact_phone: cleanText(phone),
      contact_url: cleanText(link),
      is_active: active,
    }
    const found = coachProblem(input)
    setProblem(found)
    if (!found) void onSave(input)
  }

  return (
    <form ref={formRef} className="form-panel max-w-[560px] space-y-3 py-3" onSubmit={submit} aria-label={coach ? `Edit ${coach.full_name}` : 'Add a coach'}>
      <TextField id={`${prefix}-name`} label="Name" value={fullName} onChange={setFullName} placeholder="Coach Ana Reyes" max={80} required />
      <TextField id={`${prefix}-headline`} label="Short line (optional)" value={headline} onChange={setHeadline} placeholder="Beginners and kids · Weekends" max={120} />
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField id={`${prefix}-rate`} label="Rate per hour, Php (optional)" value={rate} onChange={setRate} type="number" inputMode="decimal" />
        <TextField id={`${prefix}-phone`} label="Phone players can call (optional)" value={phone} onChange={setPhone} type="tel" placeholder="0917 123 4567" max={24} />
      </div>
      <TextArea id={`${prefix}-bio`} label="About the coach (optional)" value={bio} onChange={setBio} max={1000} rows={3} />
      <TextField id={`${prefix}-link`} label="Facebook or Messenger link (optional)" value={link} onChange={setLink} type="url" placeholder="https://m.me/coachana" max={300} />
      <ActiveToggle id={`${prefix}-active`} checked={active} onChange={setActive} hint="Turn off while the coach is away, without deleting them." />
      {problem ? <p className="text-body font-semibold text-red-700" role="alert">{problem}</p> : null}
      <FormButtons saving={saving} onCancel={onCancel} label={coach ? 'Save' : 'Add'} />
    </form>
  )
}
