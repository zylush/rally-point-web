import { describe, expect, it } from 'vitest'
import { csvCell, csvFilename, slugPart, toCsv } from './csv'

describe('csvCell', () => {
  it('leaves plain text and numbers alone', () => {
    expect(csvCell('Rally Point')).toBe('Rally Point')
    expect(csvCell(1250.5)).toBe('1250.5')
    expect(csvCell(0)).toBe('0')
  })

  it('writes empty for null, undefined and non-finite numbers', () => {
    expect(csvCell(null)).toBe('')
    expect(csvCell(undefined)).toBe('')
    expect(csvCell(Number.NaN)).toBe('')
    expect(csvCell(Number.POSITIVE_INFINITY)).toBe('')
  })

  it('quotes fields with commas', () => {
    expect(csvCell('Dumaguete, Negros')).toBe('"Dumaguete, Negros"')
  })

  it('doubles quotes inside a quoted field', () => {
    expect(csvCell('The "Brine" Club')).toBe('"The ""Brine"" Club"')
  })

  it('quotes fields with line breaks', () => {
    expect(csvCell('line one\nline two')).toBe('"line one\nline two"')
    expect(csvCell('a\r\nb')).toBe('"a\r\nb"')
  })

  it('stops a spreadsheet reading text as a formula', () => {
    expect(csvCell('=SUM(A1:A9)')).toBe("'=SUM(A1:A9)")
    expect(csvCell('+1')).toBe("'+1")
    expect(csvCell('@club')).toBe("'@club")
    expect(csvCell('-cmd|x')).toBe("'-cmd|x")
  })

  it('does not touch negative numbers', () => {
    expect(csvCell(-5)).toBe('-5')
  })

  it('writes booleans as words', () => {
    expect(csvCell(true)).toBe('true')
    expect(csvCell(false)).toBe('false')
  })
})

describe('toCsv', () => {
  it('joins cells with commas and rows with CRLF', () => {
    expect(toCsv([['Date', 'Total'], ['2026-12-01', 10]])).toBe('Date,Total\r\n2026-12-01,10')
  })

  it('keeps a blank row blank and escapes inside rows', () => {
    expect(toCsv([['a'], [], ['x, y', 'say "hi"']])).toBe('a\r\n\r\n"x, y","say ""hi"""')
  })
})

describe('filenames', () => {
  it('slugs a name', () => {
    expect(slugPart('Club Analytics!')).toBe('club-analytics')
  })

  it('names the file by page, period and export date', () => {
    expect(csvFilename('club-analytics', 30, '2026-12-07')).toBe('brinely-club-analytics-30d-2026-12-07.csv')
  })
})
