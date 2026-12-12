import { BOOKING_HOLD_MINUTES, CONFIRM_PAYMENT_HOURS } from '../types'
import type { Role } from '../types'

export const helpFaqs = [
  {
    question: 'How do I book a court?',
    answer:
      `Open Find a court, choose a club and pick your court and hours. Your hours are held for ${BOOKING_HOLD_MINUTES} minutes while you pay the club and send the payment reference number. The club has up to ${CONFIRM_PAYMENT_HOURS} hours, and never past your court time, to check it. Then your booking shows as Booked. Bookings are non-refundable.`,
  },
  {
    question: 'How do I check in?',
    answer:
      'Open My QR in your account menu and show the code to staff when you arrive. Each code works only at its own club. Staff can also look you up by your ID number.',
  },
  {
    question: 'Can I cancel or change a booking?',
    answer:
      'You cannot cancel or change a booking yourself, and bookings are non-refundable. If something comes up, contact the club as soon as possible.',
  },
  {
    question: 'How do I renew my membership?',
    answer:
      'Open Account and choose Renew membership (or Become a member) for your club. Pay the club at the front desk or by online payment, and staff will confirm it.',
  },
  {
    question: 'What are the club hours?',
    answer:
      'Each location sets its own opening hours. Open Find a court and choose the club to see them, in Philippine time. Check them before you book.',
  },
] as const

type HelpAction = { label: string; to: string }

// Members get the same answers as the login page, plus a link where one helps.
const memberActions: Partial<Record<(typeof helpFaqs)[number]['question'], HelpAction>> = {
  'How do I book a court?': { label: 'Find a court', to: '/clubs' },
  'How do I check in?': { label: 'Open My QR', to: '/member/pass' },
  'How do I renew my membership?': { label: 'Open Account', to: '/member' },
}

export const signedInHelpFaqs: Record<
  Role,
  readonly {
    question: string
    answer: string
    action?: HelpAction
  }[]
> = {
  member: helpFaqs.map((faq) => ({ ...faq, action: memberActions[faq.question] })),
  staff: [
    {
      question: 'Where can I check in a member?',
      answer: 'Use Check in to look up a member and help them check in.',
      action: { label: 'Go to Check in', to: '/staff/checkin' },
    },
    {
      question: 'Where can I check the schedule?',
      answer: 'Open Schedule to review the court schedule.',
      action: { label: 'Open Schedule', to: '/staff/board' },
    },
    {
      question: 'Where can I review court status?',
      answer: 'Open Courts to review the courts and their current status.',
      action: { label: 'Open Courts', to: '/staff/courts' },
    },
    {
      question: 'How do I follow up on an inquiry?',
      answer:
        'Submit a question in Help. Your inquiries section shows its status and any Admin reply.',
    },
  ],
  admin: [
    {
      question: 'Where can I review bookings?',
      answer: 'Open Bookings to review club bookings.',
      action: { label: 'Open Bookings', to: '/admin/bookings' },
    },
    {
      question: 'Where can I manage club operations?',
      answer: 'Open Floor to access the club operations workspace.',
      action: { label: 'Open Floor', to: '/admin/ops' },
    },
    {
      question: 'Where can I check the schedule?',
      answer: 'Open Schedule to review the court schedule.',
      action: { label: 'Open Schedule', to: '/admin/board' },
    },
    {
      question: 'How do I respond to a Staff inquiry?',
      answer:
        'Open Inquiry inbox in Help to review inquiries, update status, and send one reply per inquiry.',
    },
  ],
  superadmin: [
    {
      question: 'Where can I review platform activity?',
      answer: 'Open Overview to access the superadmin workspace.',
      action: { label: 'Open Overview', to: '/superadmin' },
    },
    {
      question: 'Who do I contact about platform operations?',
      answer:
        'Use the Platform operations contact details in Help for cloud infrastructure, database hosting, or payment provider escalations.',
    },
  ],
}
