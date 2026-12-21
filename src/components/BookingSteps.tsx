import { Check } from 'lucide-react'

/** Where a player is in booking a court. `checking` is the pay step once the payment has been sent. */
export type BookingStep = 'choose' | 'login' | 'pay' | 'checking' | 'confirmed'

const STEP_LABELS: Record<BookingStep, string> = {
  choose: 'Choose a time',
  login: 'Log in',
  pay: 'Pay',
  checking: 'Checking payment',
  confirmed: 'Confirmed',
}

/**
 * The booking steps in order: choose a time, log in (only for someone who started as a visitor), pay, confirmed.
 * While a payment is being checked, "Checking payment" takes the place of "Pay", so nobody thinks they must pay again.
 */
function bookingSteps(visitor: boolean, checking: boolean): BookingStep[] {
  const pay = checking ? 'checking' : 'pay'
  return visitor ? ['choose', 'login', pay, 'confirmed'] : ['choose', pay, 'confirmed']
}

/**
 * The booking steps as numbered circles joined by a line, at every width: finished steps get a tick,
 * the current one is filled in and carries aria-current="step", later ones are outlined.
 * `visitor` should stay true for someone who logged in partway, so the count never jumps from 4 to 3.
 */
export function BookingSteps({ current, visitor }: { current: BookingStep; visitor: boolean }) {
  const steps = bookingSteps(visitor, current === 'checking')
  // A signed-in player is never on the log-in step; they are still choosing.
  const currentIndex = Math.max(0, steps.indexOf(current))
  return (
    <nav aria-label="Booking progress" className="px-1">
      <p className="sr-only">{`Step ${currentIndex + 1} of ${steps.length}: ${STEP_LABELS[steps[currentIndex]]}`}</p>
      <ol aria-label="Booking steps" className="flex items-start">
        {steps.map((step, index) => {
          const isCurrent = index === currentIndex
          const done = index < currentIndex
          return (
            <li
              key={step}
              aria-current={isCurrent ? 'step' : undefined}
              className="relative flex flex-1 flex-col items-center gap-1 text-center"
            >
              {index > 0 ? (
                <span
                  aria-hidden
                  className={`absolute top-3.5 right-1/2 h-0.5 w-full -translate-y-1/2 ${
                    index <= currentIndex ? 'bg-brand-600' : 'bg-line'
                  }`}
                />
              ) : null}
              <span
                aria-hidden
                className={`relative z-10 flex h-7 w-7 items-center justify-center rounded-full border-2 text-body font-semibold tabular-nums ${
                  isCurrent
                    ? 'border-brand-600 bg-brand-600 text-white'
                    : done
                      ? 'border-brand-600 bg-white text-brand-700'
                      : 'border-line bg-white text-muted'
                }`}
              >
                {done ? <Check size={16} strokeWidth={3} /> : index + 1}
              </span>
              <span
                className={`text-caption leading-tight ${
                  isCurrent ? 'font-semibold text-brand-800' : done ? 'text-ink' : 'text-muted'
                }`}
              >
                {STEP_LABELS[step]}
              </span>
              {done ? <span className="sr-only">(done)</span> : null}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
