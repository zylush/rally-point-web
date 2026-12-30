import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { PeriodSwitch, SortableTable } from '.'

describe('PeriodSwitch', () => {
  it('changes period on click and displays active and comparison ranges', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(
      <PeriodSwitch
        value={{ kind: '30d' }}
        onChange={onChange}
        rangeText="Oct 26 – Nov 24, 2026"
        comparisonText="Compared with Sep 26 – Oct 25, 2026"
      />,
    )
    expect(screen.getByRole('radio', { name: 'Last 30 days' })).toHaveAttribute('aria-checked', 'true')
    await user.click(screen.getByRole('radio', { name: 'Last 90 days' }))
    expect(onChange).toHaveBeenCalledWith({ kind: '90d' })
    await user.click(screen.getByRole('radio', { name: 'Last 24 hours' }))
    expect(onChange).toHaveBeenCalledWith({ kind: '24h' })
    await user.click(screen.getByRole('radio', { name: 'Month to date' }))
    expect(onChange).toHaveBeenCalledWith({ kind: 'mtd' })
    expect(screen.getByText('Oct 26 – Nov 24, 2026')).toBeInTheDocument()
    expect(screen.getByText('Compared with Sep 26 – Oct 25, 2026')).toBeInTheDocument()
  })

  it('moves with the arrow keys and wraps around', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<PeriodSwitch value={{ kind: '30d' }} onChange={onChange} />)
    await user.tab()
    expect(screen.getByRole('radio', { name: 'Last 30 days' })).toHaveFocus()
    await user.keyboard('{ArrowRight}')
    expect(onChange).toHaveBeenLastCalledWith({ kind: '90d' })
    expect(screen.getByRole('radio', { name: 'Last 90 days' })).toHaveFocus()
    await user.keyboard('{Home}')
    expect(onChange).toHaveBeenLastCalledWith({ kind: '24h' })
    await user.keyboard('{ArrowLeft}')
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'custom' }))
  })

  it('validates custom date ranges and applies valid ones', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<PeriodSwitch value={{ kind: 'custom', from: '2026-11-01', to: '2026-11-10' }} onChange={onChange} />)

    const fromInput = screen.getByLabelText('From (PH date)')
    const toInput = screen.getByLabelText('To (PH date)')
    const applyBtn = screen.getByRole('button', { name: 'Apply range' })

    // Invalid: start > end
    fireEvent.change(fromInput, { target: { value: '2026-11-15' } })
    expect(screen.getByRole('alert')).toHaveTextContent('Start date must be on or before end date.')
    expect(applyBtn).toBeDisabled()

    // Invalid: > 366 days
    fireEvent.change(fromInput, { target: { value: '2025-01-01' } })
    fireEvent.change(toInput, { target: { value: '2026-01-02' } })
    expect(screen.getByRole('alert')).toHaveTextContent('366 days or less')
    expect(applyBtn).toBeDisabled()

    // Valid range
    fireEvent.change(fromInput, { target: { value: '2026-11-05' } })
    fireEvent.change(toInput, { target: { value: '2026-11-12' } })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(applyBtn).toBeEnabled()
    await user.click(applyBtn)
    expect(onChange).toHaveBeenCalledWith({ kind: 'custom', from: '2026-11-05', to: '2026-11-12' })
  })
})

interface Row {
  id: string
  name: string
  hours: number
}

const rows: Row[] = [
  { id: 'a', name: 'Court 2', hours: 10 },
  { id: 'b', name: 'Court 1', hours: 30 },
  { id: 'c', name: 'Court 10', hours: 20 },
]

function renderTable() {
  render(
    <SortableTable
      caption="Courts"
      rows={rows}
      rowKey={(row) => row.id}
      columns={[
        { key: 'name', header: 'Court', render: (row) => row.name, sortValue: (row) => row.name },
        { key: 'hours', header: 'Hours', render: (row) => `${row.hours} h`, sortValue: (row) => row.hours, align: 'right' },
      ]}
      initialSort={{ key: 'hours', dir: 'desc' }}
    />,
  )
  const table = screen.getByRole('table', { name: 'Courts' })
  const names = () => within(table).getAllByRole('row').slice(1).map((row) => (row as HTMLTableRowElement).cells[0].textContent)
  return { table, names }
}

describe('SortableTable', () => {
  it('starts with the initial sort and sorts both ways', async () => {
    const user = userEvent.setup()
    const { names } = renderTable()
    expect(names()).toEqual(['Court 1', 'Court 10', 'Court 2'])
    expect(screen.getByRole('columnheader', { name: /Hours/ })).toHaveAttribute('aria-sort', 'descending')

    await user.click(screen.getByRole('button', { name: 'Hours' }))
    expect(names()).toEqual(['Court 2', 'Court 10', 'Court 1'])
    expect(screen.getByRole('columnheader', { name: /Hours/ })).toHaveAttribute('aria-sort', 'ascending')

    await user.click(screen.getByRole('button', { name: 'Court' }))
    expect(names()).toEqual(['Court 1', 'Court 2', 'Court 10'])
    expect(screen.getByRole('columnheader', { name: /Court/ })).toHaveAttribute('aria-sort', 'ascending')
    expect(screen.getByRole('columnheader', { name: /Hours/ })).toHaveAttribute('aria-sort', 'none')

    await user.click(screen.getByRole('button', { name: 'Court' }))
    expect(names()).toEqual(['Court 10', 'Court 2', 'Court 1'])
    expect(screen.getByRole('columnheader', { name: /Court/ })).toHaveAttribute('aria-sort', 'descending')
  })

  it('renders each value once and labels cells for the phone layout', () => {
    renderTable()
    expect(screen.getAllByText('30 h')).toHaveLength(1)
    expect(screen.getByText('30 h')).toHaveAttribute('data-label', 'Hours')
  })

  it('shows the empty content when there are no rows', () => {
    render(<SortableTable caption="Courts" rows={[]} rowKey={() => ''} columns={[]} empty={<p>No courts yet</p>} />)
    expect(screen.getByText('No courts yet')).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })
})
