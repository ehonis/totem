// The serial-port field: the ports HA sees as a list, and a typed path when the port
// isn't listed (a network adapter, a port HA missed).
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import React, { useState } from 'react'
import recorded from './fixtures/flows.json'
import { FlowForm } from './FlowForm'
import { fieldsOf, type FlowValues } from './flowModel'
import type { FlowAnswer } from './types'

const zha = (recorded as unknown as { flows: Record<string, FlowAnswer> }).flows['zha.choose_serial_port']

function Harness({ ports, seen }: { ports: { value: string; label: string }[]; seen: (v: FlowValues) => void }) {
  const fields = fieldsOf({ ...zha.step, choices: { path: ports } }, zha.strings)
  const [values, setValues] = useState<FlowValues>({})
  return <FlowForm fields={fields} values={values} registry={null} problems={{}} onChange={(v) => { setValues(v); seen(v) }} />
}

describe('a serial port field', () => {
  afterEach(cleanup)

  it('lists the ports HA sees, and takes a typed path from "Enter a value…"', () => {
    let last: FlowValues = {}
    render(<Harness ports={[{ value: '/dev/ttyACM0', label: 'SkyConnect (/dev/ttyACM0)' }]} seen={(v) => { last = v }} />)
    const pick = screen.getByLabelText(/Serial device path/) as HTMLSelectElement
    expect(pick.tagName).toBe('SELECT')
    expect(screen.getByRole('option', { name: 'SkyConnect (/dev/ttyACM0)' })).toBeTruthy()
    fireEvent.change(pick, { target: { value: '/dev/ttyACM0' } })
    expect(last).toEqual({ path: '/dev/ttyACM0' })
    fireEvent.change(pick, { target: { value: '\u0000' } })
    const typed = screen.getByLabelText(/Serial device path/) as HTMLInputElement
    expect(typed.tagName).toBe('INPUT')
    fireEvent.change(typed, { target: { value: 'socket://192.0.2.7:6638' } })
    expect(last).toEqual({ path: 'socket://192.0.2.7:6638' })
  })

  it('is a typed path when HA lists no ports', () => {
    render(<Harness ports={[]} seen={() => {}} />)
    expect((screen.getByLabelText(/Serial device path/) as HTMLElement).tagName).toBe('INPUT')
  })
})
