// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// Timeline scale ("view mode") helpers. The user's pick from frappe-gantt's
// mode <select> is stored in `BoardView.fields.ganttViewMode`; when nothing
// is stored yet the scale is chosen from the date span of the rendered bars,
// so a multi-year board doesn't open with thousands of day columns.

// frappe-gantt's predefined scales, in the order its <select> lists them.
export const GANTT_VIEW_MODES = ['Hour', 'Quarter Day', 'Half Day', 'Day', 'Week', 'Month', 'Year'] as const

export type GanttViewModeName = typeof GANTT_VIEW_MODES[number]

export function isGanttViewMode(value: unknown): value is GanttViewModeName {
    return typeof value === 'string' && (GANTT_VIEW_MODES as readonly string[]).includes(value)
}

const DAY_MS = 24 * 60 * 60 * 1000

// Default scale for a span from `start` to `end`:
//   > 6 months → Month, > 6 weeks → Week, otherwise Day.
// Multi-year spans stay on Month too: frappe's Year scale draws 120px per
// year, so month-long bars shrink to ~10px with their labels spilling out,
// while Month keeps a 2023–2028 board at ~130 columns (vs ~1 900 for Day).
export function autoGanttViewMode(start: Date, end: Date): GanttViewModeName {
    const sixMonthsLater = new Date(start.getTime())
    sixMonthsLater.setMonth(sixMonthsLater.getMonth() + 6)
    if (end.getTime() > sixMonthsLater.getTime()) {
        return 'Month'
    }
    if (end.getTime() - start.getTime() > 42 * DAY_MS) {
        return 'Week'
    }
    return 'Day'
}

// Parses frappe's `YYYY-MM-DD` task dates as local midnight (same as
// frappe's own `date_utils.parse`). Date objects pass through.
export function parseGanttDate(value: string | Date): Date | null {
    if (value instanceof Date) {
        return isNaN(value.getTime()) ? null : value
    }
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(value)
    if (!m) {
        return null
    }
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
}

// Scale for a set of tasks: the span from the earliest start to the latest
// end. Falls back to Day when nothing parses.
export function autoGanttViewModeForTasks(tasks: ReadonlyArray<{start: string | Date, end: string | Date}>): GanttViewModeName {
    let min: Date | null = null
    let max: Date | null = null
    for (const t of tasks) {
        const s = parseGanttDate(t.start)
        const e = parseGanttDate(t.end) || s
        if (s && (!min || s < min)) {
            min = s
        }
        if (e && (!max || e > max)) {
            max = e
        }
    }
    if (!min || !max) {
        return 'Day'
    }
    return autoGanttViewMode(min, max)
}

// Weekend shading only means something when a day is wider than a hairline.
// frappe walks every day of the chart range to build it (with two
// Intl.DateTimeFormat constructions per day), so on Month / Year scales of a
// multi-year board it is pure cost: 4px (Month) or 0.3px (Year) stripes.
export function showsWeekendShading(mode: string): boolean {
    return mode !== 'Month' && mode !== 'Year'
}
