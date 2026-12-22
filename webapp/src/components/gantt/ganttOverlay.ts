// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// Imperative helpers that sit on top of a mounted frappe-gantt chart:
// date <-> x mapping, in-place scale switching and the milestone marker
// layer. The markers live in a <g> appended to frappe's own <svg>, so they
// scroll with the bars and sit under the sticky header. frappe's `render()`
// wipes the SVG, so the Timeline redraws the layer from the `on_render`
// hook (construction, scale switch, padding extension) and after
// incremental data updates.

import Gantt, {dateUtils} from './frappe-gantt.vendor.js'

import {GanttViewModeName, showsWeekendShading} from './ganttViewMode'

export type GanttInstance = InstanceType<typeof Gantt>

// frappe's default `holidays` option (weekend shading).
const FRAPPE_WEEKEND_HOLIDAYS = {'var(--g-weekend-highlight-color)': 'weekend'}

// `holidays` option for a scale — no per-day shading pass on Month / Year.
export function holidaysForViewMode(mode: GanttViewModeName): Record<string, unknown> {
    return showsWeekendShading(mode) ? {...FRAPPE_WEEKEND_HOLIDAYS} : {}
}

// Same math frappe uses for a bar's x (Bar.compute_x).
export function ganttDateToX(gantt: GanttInstance, date: Date): number {
    return (dateUtils.diff(date, gantt.gantt_start, gantt.config.unit) / gantt.config.step) * gantt.config.column_width
}

// Inverse of ganttDateToX, to the nearest whole unit (same as frappe's own
// scroll bookkeeping).
export function ganttXToDate(gantt: GanttInstance, x: number): Date {
    return dateUtils.add(gantt.gantt_start, (x / gantt.config.column_width) * gantt.config.step, gantt.config.unit)
}

// Switch scale on a mounted chart. frappe's own mode <select> calls
// `change_view_mode(mode, true)`, which keeps the previous scale's date range
// and pixel offset — Month → Day then lays out the 30-month padding as day
// columns and lands on an unrelated date. Here the range is recomputed for
// the new scale and the date at the centre of the viewport stays centred.
export function switchGanttViewMode(gantt: GanttInstance, mode: GanttViewModeName): void {
    if (gantt.config.view_mode.name === mode) {
        return
    }
    const scroller = gantt.$container
    const centre = ganttXToDate(gantt, scroller.scrollLeft + (scroller.clientWidth / 2))
    const prevScrollTo = gantt.options.scroll_to
    gantt.options.scroll_to = ''
    gantt.options.holidays = holidaysForViewMode(mode)
    try {
        gantt.change_view_mode(mode)
    } finally {
        gantt.options.scroll_to = prevScrollTo
    }
    scroller.scrollLeft = Math.max(0, ganttDateToX(gantt, centre) - (scroller.clientWidth / 2))
}

// Bring today into view (a third in from the left), instantly. A today
// outside the chart's range clamps to the nearest end.
export function scrollGanttToToday(gantt: GanttInstance): void {
    const scroller = gantt.$container
    const x = ganttDateToX(gantt, new Date())
    const max = Math.max(0, scroller.scrollWidth - scroller.clientWidth)
    scroller.scrollLeft = Math.max(0, Math.min(max, x - (scroller.clientWidth / 3)))
}

export type MilestoneMarkerSpec = {
    cardId: string
    parentId: string

    // 'diamond' for a single day, 'segment' for a multi-day range.
    kind: 'diamond' | 'segment'

    // Diamond: local noon of its day (centres it in its day column on
    // Day-or-finer scales; coarser scales ignore the time).
    // Segment: local midnight of its first day.
    start: Date

    // Diamond: same as `start`. Segment: local midnight after its last day,
    // so consecutive segments share an edge.
    end: Date

    // `gantt-bar-color-*` class from the view's Color by property, or ''.
    colorClass: string

    // Text drawn inside a segment when it fits (the card title).
    label: string
}

export type MilestoneLayerHandlers = {

    // `anchor` is in chart content coordinates (what frappe's popup uses).
    onEnter: (marker: MilestoneMarkerSpec, anchor: {x: number, y: number}, target: Element) => void
    onLeave: () => void
    onClick: (marker: MilestoneMarkerSpec) => void
}

const SVG_NS = 'http://www.w3.org/2000/svg'
const LAYER_CLASS = 'gantt-milestones'
const MARKER_HALF_SIZE = 8

// A row carrying segments keeps its own bar as the track: the title moves
// to the upper part of the bar and the segments form a band in the lower
// part; diamonds on that row sit on the band's centre line.
const SEGMENT_HEIGHT = 11
const SEGMENT_BOTTOM_INSET = 2
const SEGMENT_RADIUS = 3
const SEGMENT_GAP = 1
const ROW_TITLE_Y = 9
const SHIFTED_TITLE_ATTR = 'data-milestone-title-y'

// Segment labels are fitted by an average glyph width instead of measuring
// text, so a redraw with hundreds of segments stays layout-free.
const SEGMENT_LABEL_PADDING = 4
const SEGMENT_LABEL_CHAR_WIDTH = 6

function fitSegmentLabel(text: string, width: number): string {
    const room = Math.floor((width - (2 * SEGMENT_LABEL_PADDING)) / SEGMENT_LABEL_CHAR_WIDTH)
    if (!text || room < 3) {
        return ''
    }
    return text.length <= room ? text : `${text.slice(0, room - 1)}…`
}

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
    const el = document.createElementNS(SVG_NS, tag)
    for (const [k, v] of Object.entries(attrs)) {
        el.setAttribute(k, String(v))
    }
    return el
}

// (Re)draw the marker layer: segments first, diamonds on top, each on its
// parent's bar row; parents without a bar are skipped. Called after every
// frappe render and after data changes, never on scroll.
export function drawMilestoneLayer(gantt: GanttInstance, markers: readonly MilestoneMarkerSpec[], handlers: MilestoneLayerHandlers): void {
    const svg = gantt.$svg
    svg.querySelector(`g.${LAYER_CLASS}`)?.remove()

    // Put back titles moved by the previous draw; their row may have lost
    // its segments (bars refreshed by frappe come back centred anyway).
    svg.querySelectorAll(`.bar-label[${SHIFTED_TITLE_ATTR}]`).forEach((label) => {
        label.setAttribute('y', label.getAttribute(SHIFTED_TITLE_ATTR) || '')
        label.removeAttribute(SHIFTED_TITLE_ATTR)
    })
    if (markers.length === 0) {
        return
    }

    const banded = new Set<string>()
    for (const m of markers) {
        if (m.kind === 'segment') {
            banded.add(m.parentId)
        }
    }
    banded.forEach((parentId) => {
        const bar = gantt.get_bar(parentId)
        const label = bar?.group.querySelector('.bar-label')
        if (bar && label) {
            label.setAttribute(SHIFTED_TITLE_ATTR, label.getAttribute('y') || '')
            label.setAttribute('y', String(Number(bar.$bar.getAttribute('y')) + ROW_TITLE_Y))
        }
    })

    const layer = svgEl('g', {class: LAYER_CLASS})
    const segmentLayer = svgEl('g', {class: 'gantt-milestones__segments'})
    const diamondLayer = svgEl('g', {class: 'gantt-milestones__diamonds'})
    layer.appendChild(segmentLayer)
    layer.appendChild(diamondLayer)

    for (const marker of markers) {
        const bar = gantt.get_bar(marker.parentId)
        if (!bar) {
            continue
        }
        const barY = Number(bar.$bar.getAttribute('y'))
        const barHeight = Number(bar.$bar.getAttribute('height'))
        const bandY = (barY + barHeight) - SEGMENT_BOTTOM_INSET - SEGMENT_HEIGHT
        const colorClass = marker.colorClass ? ` ${marker.colorClass}` : ''

        if (marker.kind === 'segment') {
            const x1 = ganttDateToX(gantt, marker.start)
            const x2 = ganttDateToX(gantt, marker.end)
            if (!isFinite(x1) || !isFinite(x2) || !isFinite(bandY)) {
                continue
            }
            const width = Math.max(1, x2 - x1 - SEGMENT_GAP)
            const group = svgEl('g', {class: `gantt-milestone gantt-milestone--segment${colorClass}`, 'data-id': marker.cardId})
            const rect = svgEl('rect', {
                class: 'gantt-milestone__shape',
                x: x1,
                y: bandY,
                width,
                height: SEGMENT_HEIGHT,
                rx: SEGMENT_RADIUS,
                ry: SEGMENT_RADIUS,
            })
            group.appendChild(rect)
            const text = fitSegmentLabel(marker.label, width)
            if (text) {
                const label = svgEl('text', {class: 'gantt-milestone__label', x: x1 + SEGMENT_LABEL_PADDING, y: bandY + (SEGMENT_HEIGHT / 2)})
                label.textContent = text
                group.appendChild(label)
            }

            // Popup just below the band, at the pointer, so moving along a
            // wide segment never runs into it.
            group.addEventListener('mouseenter', (e) => handlers.onEnter(marker, {x: e.offsetX || x1, y: bandY + SEGMENT_HEIGHT + 12}, rect))
            group.addEventListener('mouseleave', () => handlers.onLeave())
            group.addEventListener('click', () => handlers.onClick(marker))
            segmentLayer.appendChild(group)
            continue
        }

        const x = ganttDateToX(gantt, marker.start)
        const y = banded.has(marker.parentId) ? bandY + (SEGMENT_HEIGHT / 2) : barY + (barHeight / 2)
        if (!isFinite(x) || !isFinite(y)) {
            continue
        }
        const group = svgEl('g', {class: `gantt-milestone${colorClass}`, transform: `translate(${x} ${y})`, 'data-id': marker.cardId})
        const h = MARKER_HALF_SIZE
        const shape = svgEl('path', {class: 'gantt-milestone__shape', d: `M0 ${-h} L${h} 0 L0 ${h} L${-h} 0 Z`})
        group.appendChild(shape)
        group.addEventListener('mouseenter', () => handlers.onEnter(marker, {x: x + h, y}, shape))
        group.addEventListener('mouseleave', () => handlers.onLeave())
        group.addEventListener('click', () => handlers.onClick(marker))
        diamondLayer.appendChild(group)
    }
    svg.appendChild(layer)
}
