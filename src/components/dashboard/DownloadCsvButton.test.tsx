import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DownloadCsvButton } from '.'

describe('DownloadCsvButton', () => {
  it('asks for the file when clicked', async () => {
    const onDownload = vi.fn()
    render(<DownloadCsvButton onDownload={onDownload} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Download CSV' }))
    expect(onDownload).toHaveBeenCalledTimes(1)
  })

  it('is disabled until there is data', () => {
    render(<DownloadCsvButton onDownload={() => {}} disabled />)
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeDisabled()
  })
})
