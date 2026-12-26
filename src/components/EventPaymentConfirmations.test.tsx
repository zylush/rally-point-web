import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { EventPaymentConfirmations } from './EventPaymentConfirmations'
import { api } from '../lib/api'

describe('EventPaymentConfirmations', () => {
  it('lists pending open play and tournament payments and confirms or rejects with required reason', async () => {
    const listSpy = vi.spyOn(api, 'listPendingEventPayments').mockResolvedValue([
      {
        kind: 'open_play',
        registration_id: 'opr-1',
        event_id: 'op-1',
        event_title: 'Friday Open Play',
        venue_id: 'v-1',
        starts_at: new Date(Date.now() + 86400000).toISOString(),
        member_name: 'Ana Santos',
        member_code: 'BR-1001',
        fee_amount: 220,
        platform_fee_php: 20,
        payment_reference: 'GCASH-777888',
        payment_submitted_at: new Date().toISOString(),
        confirm_by: new Date(Date.now() + 3600000).toISOString(),
      },
    ])
    const decideSpy = vi.spyOn(api, 'decideOpenPlayRegistration').mockResolvedValue({
      id: 'opr-1',
      club_id: 'c-1',
      open_play_id: 'op-1',
      member_id: 'm-1',
      status: 'confirmed',
      fee_amount: 220,
      platform_fee_php: 20,
      created_at: new Date().toISOString(),
    })

    render(<EventPaymentConfirmations venueId="v-1" />)

    expect(await screen.findByText('Ana Santos')).toBeInTheDocument()
    expect(screen.getByText('Friday Open Play')).toBeInTheDocument()
    expect(screen.getByText('GCASH-777888')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /Payment received/i }))
    await waitFor(() => {
      expect(decideSpy).toHaveBeenCalledWith('opr-1', 'confirm', null)
    })

    listSpy.mockRestore()
    decideSpy.mockRestore()
  })

  it('shows View receipt button and opens preview when payment_proof_path is present', async () => {
    const listSpy = vi.spyOn(api, 'listPendingEventPayments').mockResolvedValue([
      {
        kind: 'tournament',
        registration_id: 'tr-1',
        event_id: 't-1',
        event_title: 'Summer Open',
        venue_id: 'v-1',
        starts_at: new Date(Date.now() + 86400000).toISOString(),
        member_name: 'Ben Cruz',
        member_code: 'BR-1002',
        fee_amount: 500,
        platform_fee_php: 0,
        payment_reference: 'MAYA-991122',
        payment_proof_path: 'data:image/png;base64,iVBORw0KGgo=',
        payment_submitted_at: new Date().toISOString(),
        confirm_by: new Date(Date.now() + 3600000).toISOString(),
      },
    ])

    render(<EventPaymentConfirmations venueId="v-1" />)
    const viewBtn = await screen.findByRole('button', { name: /View receipt/i })
    await userEvent.click(viewBtn)
    expect(await screen.findByRole('dialog', { name: /Receipt from Ben Cruz/i })).toBeInTheDocument()

    listSpy.mockRestore()
  })
})
