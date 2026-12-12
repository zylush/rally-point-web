import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Plus } from 'lucide-react'
import { BackButton } from '../components/BackButton'
import { AppHeader, AppShell, ClosableToast, SignOutButton } from '../components/Shell'
import { LoadingShapes, SkeletonBlock, SkeletonLine } from '../components/Skeleton'
import { api } from '../lib/api'
import { stagger } from '../lib/motion'
import type { Court, CourtInput, CourtPhoto, CourtType, PictureCleanup, Profile, Venue, VenueLocationInput } from '../types'
import { courtTypeLabel, hourLabel, isCourtType, openingHoursLabel, peso } from '../types'
import { directionsUrl, mapEmbedUrl, placeLine } from '../lib/maps'
import { useFocusFirstField, useInlineForm } from '../lib/formFocus'
import { CourtPhotosEditor, VenueCoverEditor } from './AdminPhotos'
import { fileNote, linkStyle, sentence } from './adminProfileShared'

const DEFAULT_COURT_RATE = 500

/** Returns true when saved, so the form can close. */
type SaveCourt = (input: CourtInput, busyKey: string) => Promise<boolean>
type SaveLocation = (input: VenueLocationInput) => Promise<boolean>
type SaveHours = (venue: Venue, openHour: number, closeHour: number) => Promise<boolean>

/** Photo actions for venue covers and courts. */
interface PhotoActions {
  /** Null when photos cannot be loaded (for example before the photo update reaches this database). */
  photos: CourtPhoto[] | null
  progress: Record<string, string>
  addCourtPhotos: (court: Court, files: File[]) => void
  makeMain: (photo: CourtPhoto) => void
  removeCourtPhoto: (photo: CourtPhoto, courtName: string) => void
  setCover: (venue: Venue, file: File | null) => void
}

export function AdminVenues() {
  const [venues, setVenues] = useState<Venue[]>([])
  const [courts, setCourts] = useState<Court[]>([])
  const [staff, setStaff] = useState<Profile[]>([])
  const [photos, setPhotos] = useState<CourtPhoto[] | null>(null)
  const [progress, setProgress] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [slug, setSlug] = useState('')
  const venueForm = useInlineForm()

  // Only the first load shows placeholders. Later reloads (after each save) keep the
  // cards on screen, so open forms, focus and scroll position stay where they were.
  const reload = useCallback(async () => {
    try {
      const [nextVenues, nextCourts, nextStaff, nextPhotos] = await Promise.all([
        api.listAllVenues(),
        api.listCourts(),
        api.staffAccounts(),
        // Photos are optional here: the rest of the page works without them.
        api.listCourtPhotos().catch(() => null),
      ])
      setVenues(nextVenues)
      setCourts(nextCourts)
      setPhotos(nextPhotos)
      setStaff(nextStaff.filter((account) => account.role === 'staff'))
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not load venue settings')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  async function createVenue(event: FormEvent) {
    event.preventDefault()
    setBusy('new-venue')
    try {
      await api.upsertVenue({
        name: name.trim(),
        slug: slug.trim().toLowerCase(),
        timezone: 'Asia/Manila',
        open_hour: 0,
        close_hour: 24,
        is_active: true,
      })
      setName('')
      setSlug('')
      setMessage('Venue added. Add its courts so players can book it.')
      venueForm.close()
      await reload()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not add venue')
    } finally {
      setBusy(null)
    }
  }

  async function toggleVenue(venue: Venue) {
    setBusy(venue.id)
    try {
      await api.upsertVenue({ ...venue, is_active: !venue.is_active })
      setMessage(venue.is_active ? 'Venue deactivated; history is retained' : 'Venue activated')
      await reload()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not update venue')
    } finally {
      setBusy(null)
    }
  }

  const saveCourt: SaveCourt = async (input, busyKey) => {
    setBusy(busyKey)
    try {
      const saved = await api.upsertCourt(input)
      setMessage(input.id ? `${saved.name} saved` : `${saved.name} added`)
      await reload()
      return true
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not save the court')
      return false
    } finally {
      setBusy(null)
    }
  }

  const saveHours: SaveHours = async (venue, openHour, closeHour) => {
    setBusy(`hours:${venue.id}`)
    try {
      await api.upsertVenue({ ...venue, open_hour: openHour, close_hour: closeHour })
      setMessage(`Opening hours of ${venue.name} saved`)
      await reload()
      return true
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not save the opening hours')
      return false
    } finally {
      setBusy(null)
    }
  }

  const saveLocation: SaveLocation = async (input) => {
    setBusy(`location:${input.venue_id}`)
    try {
      await api.updateVenueLocation(input)
      setMessage('Location saved')
      await reload()
      return true
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not save the location')
      return false
    } finally {
      setBusy(null)
    }
  }

  const reloadPhotos = useCallback(async () => {
    setPhotos(await api.listCourtPhotos().catch(() => null))
  }, [])

  async function addCourtPhotos(court: Court, files: File[]) {
    const key = `photo:${court.id}`
    setBusy(key)
    let added = 0
    try {
      for (const [index, file] of files.entries()) {
        setProgress((now) => ({ ...now, [key]: files.length > 1 ? `Uploading ${index + 1} of ${files.length}…` : 'Uploading…' }))
        await api.addCourtPhoto(court.id, file)
        added += 1
      }
      setMessage(added === 1 ? `Photo added to ${court.name}` : `${added} photos added to ${court.name}`)
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Could not add the photo'
      setMessage(added ? `${added} added, then: ${reason}` : reason)
    } finally {
      setProgress((now) => {
        const rest = { ...now }
        delete rest[key]
        return rest
      })
      setBusy(null)
      await reloadPhotos()
    }
  }

  async function runPhotoAction(key: string, action: () => Promise<PictureCleanup | void>, done: string) {
    setBusy(key)
    try {
      const note = fileNote((await action()) ?? { fileLeftBehind: false })
      setMessage(note ? `${sentence(done)} ${note}` : done)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not update the photo')
    } finally {
      setBusy(null)
      await reloadPhotos()
    }
  }

  const photoActions: PhotoActions = {
    photos,
    progress,
    addCourtPhotos: (court, files) => void addCourtPhotos(court, files),
    makeMain: (photo) => void runPhotoAction(`photo:${photo.court_id}`, () => api.makeMainCourtPhoto(photo.id), 'Main photo changed'),
    removeCourtPhoto: (photo, courtName) => {
      if (!window.confirm(`Remove this photo of ${courtName}? Players will no longer see it.`)) return
      void runPhotoAction(`photo:${photo.court_id}`, () => api.removeCourtPhoto(photo.id), 'Photo removed')
    },
    setCover: (venue, file) => {
      if (!file && !window.confirm(`Remove the cover photo of ${venue.name}?`)) return
      void runPhotoAction(`cover:${venue.id}`, () => api.setVenueCover(venue.id, file), file ? 'Cover photo saved' : 'Cover photo removed')
    },
  }

  async function toggleGrant(account: Profile, venue: Venue) {
    const assigned = account.venue_ids?.includes(venue.id) ?? false
    setBusy(`${account.id}:${venue.id}`)
    try {
      await api.setStaffVenueGrant(account.id, venue.id, !assigned)
      setMessage(!assigned ? `${account.full_name} can now work at ${venue.name}` : `Access removed from ${venue.name}`)
      await reload()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not update assignment')
    } finally {
      setBusy(null)
    }
  }

  return (
    <AppShell role="admin">
      <AppHeader title="Venues & courts" subtitle="Venues, their courts, and staff access" left={<span className="shrink-0"><BackButton /></span>} right={<SignOutButton />} />
      <main className="safe-bottom space-y-3 px-4 pt-3">
        {loading ? <VenuesLoading /> : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <p className="text-body text-muted">
                {venues.length === 0 ? 'No venues yet. Add your first one.' : venues.length === 1 ? '1 venue' : `${venues.length} venues`}
              </p>
              {venueForm.editing ? null : (
                <button type="button" id="venue-add" className="btn-secondary" onClick={() => venueForm.open('new', 'venue-add')}>
                  <Plus size={18} aria-hidden /> Add a venue
                </button>
              )}
            </div>
            {venueForm.editing ? (
              <NewVenueForm
                name={name}
                slug={slug}
                saving={busy === 'new-venue'}
                onName={setName}
                onSlug={setSlug}
                onCancel={venueForm.close}
                onSubmit={createVenue}
              />
            ) : null}

            {venues.map((venue, index) => (
              <VenueCard
                key={venue.id}
                index={index}
                venue={venue}
                courts={courts.filter((court) => court.venue_id === venue.id)}
                busy={busy}
                onToggleVenue={() => void toggleVenue(venue)}
                onSaveCourt={saveCourt}
                onSaveLocation={saveLocation}
                onSaveHours={saveHours}
                photoActions={photoActions}
              />
            ))}

            <section className="enter-rise card p-4 space-y-3" style={stagger(venues.length)}>
              <div>
                <h2 className="text-title font-semibold text-ink">Where staff work</h2>
                <p className="text-body text-muted">Tick the venues each staff member can work at. Admins can work at every venue.</p>
              </div>
              {staff.length === 0 ? <p className="text-body text-muted">No staff accounts yet.</p> : staff.map((account) => (
                <div key={account.id} role="group" aria-label={`Venues for ${account.full_name}`} className="border-t border-line pt-2">
                  <p className="text-subtitle font-semibold text-ink">{account.full_name}</p>
                  <div className="tick-grid">
                    {venues.map((venue) => {
                      const checked = account.venue_ids?.includes(venue.id) ?? false
                      const controlBusy = busy === `${account.id}:${venue.id}`
                      return (
                        <label key={venue.id}>
                          <input
                            type="checkbox"
                            className="h-5 w-5 shrink-0"
                            checked={checked}
                            disabled={controlBusy || !venue.is_active}
                            onChange={() => void toggleGrant(account, venue)}
                          />
                          <span className="min-w-0">{venue.name}{controlBusy ? <span className="block text-muted">Saving…</span> : null}</span>
                        </label>
                      )
                    })}
                  </div>
                </div>
              ))}
            </section>
          </>
        )}
      </main>
      {message ? <ClosableToast text={message} onClose={() => setMessage(null)} /> : null}
    </AppShell>
  )
}

/** Shaped like the top row, then two venue cards: name, hours and location rows, and courts. */
function VenuesLoading() {
  return (
    <LoadingShapes label="Loading venues and courts…">
      <div className="space-y-3" aria-hidden>
        <div className="flex items-center justify-between">
          <SkeletonLine size="small" className="w-20" />
          <SkeletonBlock className="h-[48px] w-36 rounded-[10px]!" />
        </div>
        {[0, 1].map((card) => (
          <div key={card} className="card p-4 space-y-3">
            <SkeletonLine size="subtitle" className="w-1/2" />
            {[0, 1, 2, 3].map((key) => (
              <div key={key} className="flex items-center justify-between gap-3 border-t border-line pt-3">
                <div className="min-w-0 flex-1">
                  <SkeletonLine size="subtitle" className="w-24" />
                  <SkeletonLine size="small" className="w-40 max-w-full" />
                </div>
                <SkeletonBlock className="h-[48px] w-16 shrink-0 rounded-[10px]!" />
              </div>
            ))}
          </div>
        ))}
      </div>
    </LoadingShapes>
  )
}

/** A new venue, opened on demand. What was typed stays if the form is closed or the save fails. */
function NewVenueForm({
  name, slug, saving, onName, onSlug, onCancel, onSubmit,
}: {
  name: string
  slug: string
  saving: boolean
  onName: (value: string) => void
  onSlug: (value: string) => void
  onCancel: () => void
  onSubmit: (event: FormEvent) => void
}) {
  const formRef = useRef<HTMLFormElement>(null)
  useFocusFirstField(formRef)
  return (
    <form ref={formRef} className="form-panel card p-4 space-y-3" onSubmit={onSubmit} aria-labelledby="new-venue-title">
      <div>
        <h2 id="new-venue-title" className="text-title font-semibold text-ink">Add a venue</h2>
        <p className="text-body text-muted">It starts open 24 hours, Philippine time. Set its hours and courts after adding it.</p>
      </div>
      <div className="form-grid">
        <div>
          <label className="label" htmlFor="venue-name">Venue name</label>
          <input id="venue-name" className="input" value={name} onChange={(event) => onName(event.target.value)} required />
        </div>
        <div>
          <label className="label" htmlFor="venue-slug">Link name</label>
          <input id="venue-slug" className="input" value={slug} onChange={(event) => onSlug(event.target.value)} aria-describedby="venue-slug-hint" autoCapitalize="none" required />
          <p id="venue-slug-hint" className="mt-1 text-body text-muted">A short name with no spaces, different for each venue. Example: downtown</p>
        </div>
      </div>
      <div className="action-row">
        <button className="btn-primary max-sm:flex-1" type="submit" disabled={saving} aria-busy={saving}>
          {saving ? 'Adding…' : 'Add venue'}
        </button>
        <button type="button" className="btn-secondary" onClick={onCancel} disabled={saving}>Cancel</button>
      </div>
    </form>
  )
}

function VenueCard({
  venue,
  index,
  courts,
  busy,
  onToggleVenue,
  onSaveCourt,
  onSaveLocation,
  onSaveHours,
  photoActions,
}: {
  venue: Venue
  /** Position in the list, for the entrance cascade. */
  index: number
  courts: Court[]
  busy: string | null
  onToggleVenue: () => void
  onSaveCourt: SaveCourt
  onSaveLocation: SaveLocation
  onSaveHours: SaveHours
  photoActions: PhotoActions
}) {
  const courtForm = useInlineForm()
  const locationForm = useInlineForm()
  const hoursForm = useInlineForm()
  const hoursButtonId = `venue-${venue.id}-hours-change`
  const [photosOpenId, setPhotosOpenId] = useState<string | null>(null)
  const { photos } = photoActions
  const cover = photos?.find((photo) => photo.venue_id === venue.id && !photo.court_id) ?? null
  const place = placeLine(venue)
  const directions = directionsUrl(venue)
  const mapUrl = mapEmbedUrl(venue)
  const inService = courts.filter((court) => court.status !== 'maintenance').length
  const headingId = `venue-${venue.id}-title`
  const locationButtonId = `venue-${venue.id}-location-edit`
  const addCourtId = `venue-${venue.id}-court-add`

  return (
    <section className="enter-rise card p-4 space-y-3" style={stagger(index)} aria-labelledby={headingId}>
      <div className="flex flex-wrap items-center gap-x-3">
        <h2 id={headingId} tabIndex={-1} className="text-title font-semibold text-ink">{venue.name}</h2>
        {venue.is_active ? null : <span className="pill pill-warn">Inactive</span>}
        <p className="text-body text-muted">Link name: {venue.slug}</p>
      </div>

      <div className="border-t border-line pt-2">
        {hoursForm.editing === 'hours' ? (
          <>
            <h3 className="text-body font-semibold text-ink">Opening hours</h3>
            <HoursForm
              venue={venue}
              saving={busy === `hours:${venue.id}`}
              onCancel={hoursForm.close}
              onSave={async (openHour, closeHour) => {
                if (await onSaveHours(venue, openHour, closeHour)) hoursForm.close()
              }}
            />
          </>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-x-4">
            <div>
              <h3 className="text-body font-semibold text-ink">Opening hours</h3>
              <p className="text-body text-slate-700">{openingHoursLabel(venue.open_hour, venue.close_hour)}, Philippine time</p>
            </div>
            <button type="button" id={hoursButtonId} className={linkStyle} onClick={() => hoursForm.open('hours', hoursButtonId)}>
              Change opening hours
            </button>
          </div>
        )}
      </div>

      <div className="border-t border-line pt-2">
        {locationForm.editing ? (
          <>
            <h3 className="text-body font-semibold text-ink">Location</h3>
            <LocationForm
              venue={venue}
              saving={busy === `location:${venue.id}`}
              onCancel={locationForm.close}
              onSave={async (input) => {
                if (await onSaveLocation(input)) locationForm.close()
              }}
            />
          </>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-x-4">
            <div className="min-w-0 flex-1 basis-60">
              <h3 className="text-body font-semibold text-ink">Location</h3>
              <p className="text-body text-slate-700">
                {place || 'No address yet. Players see the club’s city until you add one.'}
              </p>
              {mapUrl ? null : place ? <p className="text-body text-muted">Add a map pin so players see a map.</p> : null}
            </div>
            <div className="flex flex-wrap gap-x-4">
              {directions ? (
                <a className={linkStyle} href={directions} target="_blank" rel="noopener noreferrer">
                  Check on Google Maps
                </a>
              ) : null}
              <button type="button" id={locationButtonId} className={linkStyle} onClick={() => locationForm.open('location', locationButtonId)}>
                {place || mapUrl ? 'Edit location' : 'Add address and map pin'}
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="border-t border-line pt-2">
      {photos ? (
        <VenueCoverEditor
          venueName={venue.name}
          cover={cover}
          busy={busy === `cover:${venue.id}`}
          onSet={(file) => photoActions.setCover(venue, file)}
          onRemove={() => photoActions.setCover(venue, null)}
        />
      ) : (
        <p className="text-body text-muted">Photos are not available yet on this system.</p>
      )}
      </div>

      <div className="border-t border-line pt-2">
        <h3 className="text-body font-semibold text-ink">Courts</h3>
        {inService === 0 ? (
          <p className="text-body font-semibold text-amber-800" role="note">
            {courts.length === 0
              ? 'No courts yet. Players cannot book this venue until you add one.'
              : 'Every court here is out of service. Players cannot book this venue.'}
          </p>
        ) : null}
        <ul className="divide-y divide-line">
          {courts.map((court) => {
            const editId = `court-${court.id}-edit`
            const courtPhotos = photos?.filter((photo) => photo.court_id === court.id)
            const photosOpen = photosOpenId === court.id
            return (
              <li key={court.id}>
                {courtForm.editing === court.id ? (
                  <CourtForm
                    venue={venue}
                    court={court}
                    saving={busy === `court:${court.id}`}
                    onCancel={courtForm.close}
                    onSave={async (input) => {
                      if (await onSaveCourt(input, `court:${court.id}`)) courtForm.close()
                    }}
                  />
                ) : (
                  <>
                    <div className="manage-row">
                      <div className="manage-row-text">
                        <div className="min-w-0">
                          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-subtitle font-semibold text-ink wrap-anywhere">
                            <span>{court.name}</span> <CourtStatusPill court={court} />
                          </p>
                          <p className="flex flex-wrap gap-x-4 text-body text-slate-700">
                            <span>{peso(court.hourly_rate)} per hour</span>
                            {court.member_rate != null ? <span>Members {peso(court.member_rate)} per hour</span> : null}
                            <span className="text-muted">{courtTypeLabel(court.court_type) ?? 'Indoor or outdoor not set'}</span>
                          </p>
                        </div>
                      </div>
                      <div className="action-row">
                        {courtPhotos ? (
                          <button
                            type="button"
                            className="btn-compact"
                            aria-expanded={photosOpen}
                            onClick={() => setPhotosOpenId(photosOpen ? null : court.id)}
                          >
                            <span>
                              {photosOpen ? 'Hide photos' : 'Photos'}{' '}
                              <span className="sr-only">of {court.name}</span>{' '}
                              {photosOpen ? '' : `(${courtPhotos.length})`}
                            </span>
                          </button>
                        ) : null}
                        <button
                          type="button"
                          id={editId}
                          className="btn-compact"
                          onClick={() => courtForm.open(court.id, editId, headingId)}
                          aria-label={`Edit ${court.name}`}
                        >
                          Edit
                        </button>
                      </div>
                    </div>
                    {courtPhotos && photosOpen ? (
                      <div className="pb-3">
                        <CourtPhotosEditor
                          courtName={court.name}
                          photos={courtPhotos}
                          busy={busy === `photo:${court.id}`}
                          progress={photoActions.progress[`photo:${court.id}`]}
                          onAdd={(files) => photoActions.addCourtPhotos(court, files)}
                          onMakeMain={photoActions.makeMain}
                          onRemove={(photo) => photoActions.removeCourtPhoto(photo, court.name)}
                        />
                      </div>
                    ) : null}
                  </>
                )}
              </li>
            )
          })}
        </ul>
        {courtForm.editing === 'new' ? (
          <CourtForm
            venue={venue}
            saving={busy === `new-court:${venue.id}`}
            onCancel={courtForm.close}
            onSave={async (input) => {
              if (await onSaveCourt(input, `new-court:${venue.id}`)) courtForm.close()
            }}
          />
        ) : (
          <button type="button" id={addCourtId} className="btn-secondary mt-1" onClick={() => courtForm.open('new', addCourtId, headingId)}>
            Add a court to {venue.name}
          </button>
        )}
      </div>

      {/* Kept small and at the bottom so it is not hit by mistake; inactive venues get a plain Activate. */}
      <div className="border-t border-line pt-3">
        <button type="button" className={venue.is_active ? 'btn-compact btn-compact-danger' : 'btn-compact'}
          onClick={onToggleVenue} disabled={busy === venue.id}>
          {venue.is_active ? `Deactivate ${venue.name}` : `Activate ${venue.name}`}
        </button>
      </div>
    </section>
  )
}

function LocationForm({
  venue,
  saving,
  onCancel,
  onSave,
}: {
  venue: Venue
  saving: boolean
  onCancel: () => void
  onSave: (input: VenueLocationInput) => Promise<void>
}) {
  const [address, setAddress] = useState(venue.address ?? '')
  const [city, setCity] = useState(venue.city ?? '')
  const [latitude, setLatitude] = useState(venue.latitude != null ? String(venue.latitude) : '')
  const [longitude, setLongitude] = useState(venue.longitude != null ? String(venue.longitude) : '')
  const id = `venue-${venue.id}-location`
  const formRef = useRef<HTMLFormElement>(null)
  useFocusFirstField(formRef)
  const asNumber = (value: string) => (value.trim() === '' ? null : Number(value))

  function submit(event: FormEvent) {
    event.preventDefault()
    void onSave({
      venue_id: venue.id,
      address: address.trim() || null,
      city: city.trim() || null,
      latitude: asNumber(latitude),
      longitude: asNumber(longitude),
    })
  }

  return (
    <form ref={formRef} className="form-panel mt-2 space-y-3 pb-2" onSubmit={submit} aria-label={`Location of ${venue.name}`}>
      <div>
        <label className="label" htmlFor={`${id}-address`}>Street address</label>
        <input id={`${id}-address`} className="input" value={address} onChange={(e) => setAddress(e.target.value)} maxLength={200} placeholder="Building, street, barangay" />
      </div>
      <div>
        <label className="label" htmlFor={`${id}-city`}>City</label>
        <input id={`${id}-city`} className="input" value={city} onChange={(e) => setCity(e.target.value)} maxLength={80} placeholder="General Santos City" />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="label" htmlFor={`${id}-lat`}>Latitude</label>
          <input id={`${id}-lat`} className="input" type="number" inputMode="decimal" step="any" min={-90} max={90} value={latitude} onChange={(e) => setLatitude(e.target.value)} placeholder="6.1164" />
        </div>
        <div>
          <label className="label" htmlFor={`${id}-lng`}>Longitude</label>
          <input id={`${id}-lng`} className="input" type="number" inputMode="decimal" step="any" min={-180} max={180} value={longitude} onChange={(e) => setLongitude(e.target.value)} placeholder="125.1716" />
        </div>
      </div>
      <p className="text-body text-muted">
        For the map pin, open Google Maps, press and hold (or right-click) on the courts, and copy the two numbers shown.
        Leave both empty for no map.
      </p>
      <div className="action-row">
        <button type="submit" className="btn-primary max-sm:flex-1" disabled={saving} aria-busy={saving}>
          {saving ? 'Saving…' : 'Save location'}
        </button>
        <button type="button" className="btn-secondary" onClick={onCancel} disabled={saving}>Cancel</button>
      </div>
    </form>
  )
}

/** Whole hours, opening 12:00 AM to 11:00 PM and closing by midnight (bookings end by closing time). */
function HoursForm({
  venue,
  saving,
  onCancel,
  onSave,
}: {
  venue: Venue
  saving: boolean
  onCancel: () => void
  onSave: (openHour: number, closeHour: number) => Promise<void>
}) {
  const [openHour, setOpenHour] = useState(venue.open_hour)
  const [closeHour, setCloseHour] = useState(venue.close_hour)
  const id = `venue-${venue.id}-hours`
  const invalid = closeHour <= openHour
  const formRef = useRef<HTMLFormElement>(null)
  useFocusFirstField(formRef)

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!invalid) void onSave(openHour, closeHour)
  }

  return (
    <form ref={formRef} className="form-panel mt-2 space-y-3 pb-2" onSubmit={submit} aria-label={`Opening hours of ${venue.name}`}>
      <div className="hours-grid">
        <div>
          <label className="label" htmlFor={`${id}-open`}>Opens</label>
          <select id={`${id}-open`} className="input" value={openHour} onChange={(event) => setOpenHour(Number(event.target.value))}>
            {Array.from({ length: 24 }, (_, hour) => <option key={hour} value={hour}>{hourLabel(hour)}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor={`${id}-close`}>Closes</label>
          <select id={`${id}-close`} className="input" value={closeHour} onChange={(event) => setCloseHour(Number(event.target.value))}>
            {Array.from({ length: 24 }, (_, index) => index + 1).map((hour) => (
              <option key={hour} value={hour}>{hour === 24 ? 'Midnight (12:00 AM)' : hourLabel(hour)}</option>
            ))}
          </select>
        </div>
      </div>
      <button type="button" className={linkStyle} onClick={() => { setOpenHour(0); setCloseHour(24) }}>
        Open 24 hours
      </button>
      <p className="text-body text-muted">
        Players can book only while you are open, and a booking must end by closing time. Closing after midnight is not
        possible yet. Bookings already made stay.
      </p>
      {invalid ? <p className="text-body font-semibold text-red-700" role="alert">Closing time must be after opening time.</p> : null}
      <div className="action-row">
        <button type="submit" className="btn-primary max-sm:flex-1" disabled={saving || invalid} aria-busy={saving}>
          {saving ? 'Saving…' : 'Save hours'}
        </button>
        <button type="button" className="btn-secondary" onClick={onCancel} disabled={saving}>Cancel</button>
      </div>
    </form>
  )
}

function CourtStatusPill({ court }: { court: Court }) {
  if (court.status === 'maintenance') return <span className="pill pill-warn whitespace-nowrap">Out of service</span>
  if (court.status === 'occupied') return <span className="pill pill-brand whitespace-nowrap">In use</span>
  return <span className="pill pill-ok whitespace-nowrap">In service</span>
}

function CourtForm({
  venue,
  court,
  saving,
  onCancel,
  onSave,
}: {
  venue: Venue
  court?: Court
  saving: boolean
  onCancel: () => void
  onSave: (input: CourtInput) => Promise<void>
}) {
  const [name, setName] = useState(court?.name ?? '')
  const [rate, setRate] = useState(String(court?.hourly_rate ?? DEFAULT_COURT_RATE))
  const [memberRate, setMemberRate] = useState(court?.member_rate != null ? String(court.member_rate) : '')
  const [inService, setInService] = useState(court ? court.status !== 'maintenance' : true)
  const [courtType, setCourtType] = useState<'' | CourtType>(court?.court_type ?? '')
  const formRef = useRef<HTMLFormElement>(null)
  useFocusFirstField(formRef)
  const idPrefix = court ? `court-${court.id}` : `new-court-${venue.id}`

  function submit(event: FormEvent) {
    event.preventDefault()
    void onSave({
      id: court?.id,
      venue_id: venue.id,
      name,
      hourly_rate: Number(rate),
      member_rate: memberRate.trim() === '' ? null : Number(memberRate),
      in_service: inService,
      court_type: courtType || null,
    })
  }

  return (
    <form ref={formRef} className="form-panel space-y-3 py-3" onSubmit={submit} aria-label={court ? `Edit ${court.name}` : `Add a court to ${venue.name}`}>
      <div className="form-grid">
        <div>
          <label className="label" htmlFor={`${idPrefix}-name`}>Court name</label>
          <input
            id={`${idPrefix}-name`}
            className="input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={40}
            required
            placeholder="Court 3"
          />
        </div>
        <div>
          <label className="label" htmlFor={`${idPrefix}-rate`}>Hourly rate (Php)</label>
          <input
            id={`${idPrefix}-rate`}
            className="input"
            type="number"
            inputMode="decimal"
            min={0}
            max={100000}
            step="0.01"
            value={rate}
            onChange={(event) => setRate(event.target.value)}
            required
          />
        </div>
        <div>
          <label className="label" htmlFor={`${idPrefix}-member-rate`}>Member rate (Php, optional)</label>
          <input
            id={`${idPrefix}-member-rate`}
            className="input"
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            value={memberRate}
            onChange={(event) => setMemberRate(event.target.value)}
            placeholder="Same as hourly rate"
          />
        </div>
        <div>
          <label className="label" htmlFor={`${idPrefix}-type`}>Indoor or outdoor</label>
          <select
            id={`${idPrefix}-type`}
            className="input"
            value={courtType}
            onChange={(event) => setCourtType(isCourtType(event.target.value) ? event.target.value : '')}
          >
            <option value="">Not set</option>
            <option value="indoor">Indoor</option>
            <option value="outdoor">Outdoor</option>
          </select>
        </div>
      </div>
      <label className="flex min-h-12 items-center gap-3 py-1 text-body">
        <input type="checkbox" className="h-5 w-5 shrink-0" checked={inService} onChange={(event) => setInService(event.target.checked)} />
        <span className="flex-1">
          <span className="font-semibold">In service</span>
          <span className="block text-muted">Out-of-service courts cannot be booked. Bookings already made stay.</span>
        </span>
      </label>
      <p className="text-body text-muted">
        Players with an active membership pay the member rate. Leave it empty to charge everyone the hourly rate.
        A new rate applies to bookings made from now on.
      </p>
      <div className="action-row">
        <button type="submit" className="btn-primary max-sm:flex-1" disabled={saving} aria-busy={saving}>
          {saving ? 'Saving…' : court ? 'Save court' : 'Add court'}
        </button>
        <button type="button" className="btn-secondary" onClick={onCancel} disabled={saving}>
          Cancel
        </button>
      </div>
    </form>
  )
}
