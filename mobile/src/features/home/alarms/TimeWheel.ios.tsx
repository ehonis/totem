// The alarm's time on iOS: SwiftUI's wheel, as the Clock app sets an alarm. The value
// is "HH:MM" on Home Assistant's clock; the wheel only edits the hour and minute.
// Off iOS: TimeWheel.tsx.
import React from 'react'
import { Host, DatePicker } from '@expo/ui/swift-ui'
import { datePickerStyle, labelsHidden } from '@expo/ui/swift-ui/modifiers'
import { colors } from '../../../theme'
import { dateOfTime, timeOfDate, type TimeWheelProps } from './time'

export default function TimeWheel({ value, onChange }: TimeWheelProps) {
  return (
    <Host matchContents={{ vertical: true }} colorScheme="dark" seedColor={colors.accent} style={{ alignSelf: 'stretch' }}>
      <DatePicker
        title="Time"
        selection={dateOfTime(value)}
        displayedComponents={['hourAndMinute']}
        onDateChange={(d) => onChange(timeOfDate(d))}
        modifiers={[datePickerStyle('wheel'), labelsHidden()]}
      />
    </Host>
  )
}
