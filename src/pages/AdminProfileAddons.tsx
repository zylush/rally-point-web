import { useRef, useState, type FormEvent } from 'react'
import { api } from '../lib/api'
import { ADDON_UNITS, MAX_CLUB_ADDONS, addonPriceLabel, addonProblem, cleanText } from '../lib/clubProfile'
import { focusById, useFocusFirstField, useInlineForm } from '../lib/formFocus'
import { stagger } from '../lib/motion'
import type { AddonUnit, ClubAddon, ClubAddonInput } from '../types'
import { ActiveToggle, FormButtons, ManageRow, SectionTitle, TextField } from './AdminProfileFields'
import { asNumber, linkStyle, removeStyle, type Run } from './adminProfileShared'

export function AddonsCard({ index, addons, busy, run }: { index: number; addons: ClubAddon[]; busy: string | null; run: Run }) {
  const { editing, open, close } = useInlineForm()
  return (
    <section className="enter-rise card p-4 space-y-3" style={stagger(index)} aria-labelledby="profile-addons">
      <SectionTitle
        id="profile-addons"
        hint="Paddle rental, balls, towels and other extras. Mark which ones players can order online during court booking and set an optional rental stock limit."
      >
        Add-ons
      </SectionTitle>
      {addons.length === 0 ? <p className="text-body text-slate-600">No add-ons yet.</p> : null}
      <ul className="divide-y divide-line border-y border-line empty:hidden">
        {addons.map((addon) => (
          <li key={addon.id}>
            {editing === addon.id ? (
              <AddonForm
                addon={addon}
                saving={busy === `addon:${addon.id}`}
                onCancel={close}
                onSave={async (input) => {
                  if (await run(`addon:${addon.id}`, () => api.upsertClubAddon(input), `${input.name.trim()} saved`)) close()
                }}
              />
            ) : (
              <ManageRow
                title={addon.name}
                shown={addon.is_active}
                meta={[
                  addonPriceLabel(addon.price, addon.unit),
                  addon.online_bookable ? 'Orderable online' : 'Club desk only',
                  addon.stock_limit != null ? `Stock limit: ${addon.stock_limit}` : null,
                  addon.description,
                ]}
              >
                <button type="button" id={`addon-${addon.id}-edit`} className={linkStyle}
                  onClick={() => open(addon.id, `addon-${addon.id}-edit`, 'profile-addons')} aria-label={`Edit ${addon.name}`}>
                  Edit
                </button>
                <button type="button" className={removeStyle} disabled={busy !== null}
                  onClick={() => {
                    if (!window.confirm(`Remove ${addon.name}? Players will no longer see it.`)) return
                    void run(`addon:${addon.id}`, () => api.removeClubAddon(addon.id), `${addon.name} removed`)
                      .then((ok) => ok && focusById('profile-addons'))
                  }}
                  aria-label={`Remove ${addon.name}`}>
                  Remove
                </button>
              </ManageRow>
            )}
          </li>
        ))}
      </ul>
      {editing === 'new' ? (
        <div className="border-b border-line">
          <AddonForm
            saving={busy === 'addon:new'}
            onCancel={close}
            onSave={async (input) => {
              if (await run('addon:new', () => api.upsertClubAddon(input), `${input.name.trim()} added`)) close()
            }}
          />
        </div>
      ) : addons.length < MAX_CLUB_ADDONS ? (
        <button type="button" id="addon-add" className="btn-secondary" onClick={() => open('new', 'addon-add', 'profile-addons')}>
          Add an add-on
        </button>
      ) : (
        <p className="text-body text-slate-600">You have the most add-ons allowed ({MAX_CLUB_ADDONS}). Remove one to add another.</p>
      )}
    </section>
  )
}

function AddonForm({
  addon, saving, onCancel, onSave,
}: {
  addon?: ClubAddon
  saving: boolean
  onCancel: () => void
  onSave: (input: ClubAddonInput) => Promise<void>
}) {
  const [name, setName] = useState<string | null>(addon?.name ?? '')
  const [description, setDescription] = useState<string | null>(addon?.description ?? '')
  const [price, setPrice] = useState<string | null>(addon ? String(addon.price) : '')
  const [unit, setUnit] = useState<AddonUnit>(addon?.unit ?? 'per_hour')
  const [active, setActive] = useState(addon?.is_active ?? true)
  const [onlineBookable, setOnlineBookable] = useState(Boolean(addon?.online_bookable))
  const [stockLimit, setStockLimit] = useState<string | null>(addon?.stock_limit != null ? String(addon.stock_limit) : '')
  const [problem, setProblem] = useState<string | null>(null)
  const prefix = addon ? `addon-${addon.id}` : 'addon-new'
  const formRef = useRef<HTMLFormElement>(null)
  useFocusFirstField(formRef)

  function submit(event: FormEvent) {
    event.preventDefault()
    const rawStock = (stockLimit ?? '').trim()
    const parsedStock = rawStock === '' ? null : Number(rawStock)
    const input: ClubAddonInput = {
      id: addon?.id,
      name: name ?? '',
      description: cleanText(description),
      price: asNumber(price) ?? Number.NaN,
      unit,
      is_active: active,
      online_bookable: onlineBookable,
      stock_limit: parsedStock,
    }
    const found = addonProblem(input)
    setProblem(found)
    if (!found) void onSave(input)
  }

  return (
    <form ref={formRef} className="form-panel max-w-[560px] space-y-3 py-3" onSubmit={submit} aria-label={addon ? `Edit ${addon.name}` : 'Add an add-on'}>
      <TextField id={`${prefix}-name`} label="Name" value={name} onChange={setName} placeholder="Paddle rental" max={60} required />
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField id={`${prefix}-price`} label="Price (Php)" value={price} onChange={setPrice} type="number" inputMode="decimal" required />
        <div>
          <label className="label" htmlFor={`${prefix}-unit`}>Charged</label>
          <select id={`${prefix}-unit`} className="input" value={unit} onChange={(event) => setUnit(event.target.value as AddonUnit)}>
            {ADDON_UNITS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </div>
      </div>
      <TextField id={`${prefix}-description`} label="Short description (optional)" value={description} onChange={setDescription} placeholder="Two paddles, ask at the desk" max={200} />
      <div className="space-y-1">
        <TextField
          id={`${prefix}-stock`}
          label="Rental stock limit (optional)"
          value={stockLimit}
          onChange={setStockLimit}
          type="number"
          inputMode="decimal"
          placeholder="Leave blank for unlimited"
        />
        <p className="text-caption text-muted">Maximum quantity bookable at the same time (e.g. 6 paddles).</p>
      </div>
      <div className="space-y-1">
        <label className="flex min-h-12 cursor-pointer items-center gap-3 text-body font-semibold text-ink">
          <input
            id={`${prefix}-online`}
            type="checkbox"
            className="h-5 w-5 accent-brand-700"
            checked={onlineBookable}
            onChange={(event) => setOnlineBookable(event.target.checked)}
          />
          <span>Can be ordered online</span>
        </label>
        <p className="pl-8 text-caption text-muted">Players can choose this while booking a court and pay for it together with their court.</p>
      </div>
      <ActiveToggle id={`${prefix}-active`} checked={active} onChange={setActive} hint="Turn off when it is not available, without deleting it." />
      {problem ? <p className="text-body font-semibold text-red-700" role="alert">{problem}</p> : null}
      <FormButtons saving={saving} onCancel={onCancel} label={addon ? 'Save' : 'Add'} />
    </form>
  )
}
