import { useRef } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { useModalDialog } from './useModalDialog'

function Dialog() {
  const dialogRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  useModalDialog(true, { dialogRef, initialFocusRef: titleRef, onEscape: vi.fn() })
  return (
    <>
      <button type="button">Outside</button>
      <div ref={dialogRef} role="dialog">
        <h2 ref={titleRef} tabIndex={-1}>Title</h2>
        <button type="button">First</button>
        <button type="button">Middle</button>
        <button type="button">Last</button>
      </div>
    </>
  )
}

it('keeps Shift+Tab inside when focus starts on a heading that Tab cannot reach', async () => {
  const user = userEvent.setup()
  render(<Dialog />)
  expect(screen.getByRole('heading')).toHaveFocus()
  await user.tab({ shift: true })
  expect(screen.getByRole('button', { name: 'Last' })).toHaveFocus()
  await user.tab({ shift: true })
  expect(screen.getByRole('button', { name: 'Middle' })).toHaveFocus()
  await user.tab()
  await user.tab()
  expect(screen.getByRole('button', { name: 'First' })).toHaveFocus()
})
