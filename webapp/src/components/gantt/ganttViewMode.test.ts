// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {
    autoGanttViewMode,
    autoGanttViewModeForTasks,
    isGanttViewMode,
    parseGanttDate,
    showsWeekendShading,
} from './ganttViewMode'

describe('components/gantt/ganttViewMode', () => {
    test('isGanttViewMode accepts only frappe scale names', () => {
        expect(isGanttViewMode('Day')).toBe(true)
        expect(isGanttViewMode('Quarter Day')).toBe(true)
        expect(isGanttViewMode('Year')).toBe(true)
        expect(isGanttViewMode('day')).toBe(false)
        expect(isGanttViewMode('')).toBe(false)
        expect(isGanttViewMode(undefined)).toBe(false)
        expect(isGanttViewMode(3)).toBe(false)
    })

    test('short spans stay on Day', () => {
        expect(autoGanttViewMode(new Date(2026, 0, 1), new Date(2026, 0, 1))).toBe('Day')
        expect(autoGanttViewMode(new Date(2026, 0, 1), new Date(2026, 1, 12))).toBe('Day') // exactly 6 weeks
    })

    test('spans over 6 weeks use Week', () => {
        expect(autoGanttViewMode(new Date(2026, 0, 1), new Date(2026, 1, 13))).toBe('Week')
        expect(autoGanttViewMode(new Date(2026, 0, 1), new Date(2026, 6, 1))).toBe('Week') // exactly 6 months
    })

    test('spans over 6 months use Month, multi-year included', () => {
        expect(autoGanttViewMode(new Date(2026, 0, 1), new Date(2026, 6, 2))).toBe('Month')
        expect(autoGanttViewMode(new Date(2023, 0, 1), new Date(2028, 11, 31))).toBe('Month')
    })

    test('parseGanttDate reads YYYY-MM-DD as local midnight', () => {
        const d = parseGanttDate('2026-03-09')
        expect(d?.getFullYear()).toBe(2026)
        expect(d?.getMonth()).toBe(2)
        expect(d?.getDate()).toBe(9)
        expect(d?.getHours()).toBe(0)
        expect(parseGanttDate('garbage')).toBeNull()
    })

    test('autoGanttViewModeForTasks uses earliest start and latest end', () => {
        expect(autoGanttViewModeForTasks([])).toBe('Day')
        expect(autoGanttViewModeForTasks([
            {start: '2026-01-05', end: '2026-01-09'},
            {start: '2026-01-01', end: '2026-01-02'},
        ])).toBe('Day')
        expect(autoGanttViewModeForTasks([
            {start: '2026-01-01', end: '2026-01-02'},
            {start: '2026-03-01', end: '2026-03-20'},
        ])).toBe('Week')
        expect(autoGanttViewModeForTasks([
            {start: '2023-02-01', end: '2023-03-01'},
            {start: '2027-05-01', end: '2028-04-30'},
        ])).toBe('Month')
    })

    test('weekend shading is skipped on Month and Year', () => {
        expect(showsWeekendShading('Day')).toBe(true)
        expect(showsWeekendShading('Week')).toBe(true)
        expect(showsWeekendShading('Month')).toBe(false)
        expect(showsWeekendShading('Year')).toBe(false)
    })
})
