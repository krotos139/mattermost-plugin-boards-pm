// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// frappe-gantt ships without TypeScript declarations. This is the minimal
// surface we use — the full API is documented at
// https://github.com/frappe/gantt.
declare module 'frappe-gantt' {
    export interface GanttTask {
        id: string
        name: string
        start: string | Date
        end: string | Date
        progress?: number
        dependencies?: string
        custom_class?: string
    }

    export type GanttViewMode = 'Quarter Day' | 'Half Day' | 'Day' | 'Week' | 'Month' | 'Year' | string

    export interface GanttOptions {
        view_mode?: GanttViewMode
        view_mode_select?: boolean
        date_format?: string
        bar_height?: number
        padding?: number
        column_width?: number
        readonly?: boolean
        readonly_progress?: boolean
        readonly_dates?: boolean
        infinite_padding?: boolean
        scroll_to?: 'today' | 'start' | 'end' | string
        today_button?: boolean
        language?: string
        popup?: ((ctx: {
            task: GanttTask
            chart: any
            get_title: () => HTMLElement
            set_title: (html: string) => void
            get_subtitle: () => HTMLElement
            set_subtitle: (html: string) => void
            get_details: () => HTMLElement
            set_details: (html: string) => void
            add_action: (html: string | ((task: GanttTask) => string), func: (task: GanttTask, chart: any, e: Event) => void) => void
        }) => string | false | undefined) | false
        on_click?: (task: GanttTask) => void
        on_double_click?: (task: GanttTask) => void
        on_date_change?: (task: GanttTask, start: Date, end: Date) => void
        on_progress_change?: (task: GanttTask, progress: number) => void
        on_view_change?: (mode: GanttViewMode) => void
        // Local patch in the vendored bundle: fired at the end of every
        // `render()` (construction, view-mode switch, padding extension).
        on_render?: (gantt: Gantt) => void
        // Map of fill colour -> day predicate / list ('weekend' preset).
        // An empty object disables the per-day highlight pass.
        holidays?: Record<string, unknown>
    }

    // Internal per-bar object (frappe's `Bar`). Only the bits the overlay
    // layers read are declared.
    export interface GanttBar {
        task: GanttTask
        $bar: SVGRectElement
        group: SVGGElement
        update_arrow_position(): void
    }

    export default class Gantt {
        constructor(wrapper: HTMLElement | string, tasks: GanttTask[], options?: GanttOptions)
        refresh(tasks: GanttTask[]): void
        update_options(options: GanttOptions): void
        // `_start` / `_end` are frappe's cached Date values; pass them to
        // move a bar (end is exclusive), otherwise `refresh()` keeps the
        // old position.
        update_task(id: string, newDetails: Partial<GanttTask> & {_start?: Date, _end?: Date}): void
        change_view_mode(mode: GanttViewMode, maintainPos?: boolean): void
        scroll_current(): void

        // Internals read by the Timeline overlays (milestone markers,
        // view-mode switching). Present on every instance after
        // construction; not part of frappe's documented API.
        $svg: SVGSVGElement
        $container: HTMLElement
        gantt_start: Date
        gantt_end: Date
        options: GanttOptions & {view_mode: GanttViewMode}
        config: {
            unit: string
            step: number
            column_width: number
            header_height: number
            view_mode: {name: GanttViewMode}
        }
        get_bar(id: string): GanttBar | undefined
        show_popup(opts: {x: number, y: number, task: GanttTask, target: Element}): void
        hide_popup(): void
    }

    // frappe's `date_utils` (exported as `dateUtils` by the vendored bundle's local patch).
    export const dateUtils: {
        diff(a: Date, b: Date, unit?: string): number
        add(date: Date, qty: number, unit: string): Date
    }
}
