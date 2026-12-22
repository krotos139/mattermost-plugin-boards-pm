// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// Timeline / Gantt view powered by frappe-gantt (MIT). Mounts the chart
// imperatively into a div and bridges click + drag events back to the
// Focalboard mutator. "Display by" picks the date property used to size
// the bars; "Linked by" picks the task / multiTask property whose value
// lists the children of the parent task — those are what cascade when a
// parent is dragged. "Progress by" picks a number property (0-100) used
// for the in-bar progress fill. "Milestones" picks a task / multiTask
// property: a card pointing at another card in the view is drawn on that
// card's row instead of as its own row — a diamond for a single day, a
// segment for a multi-day range (ganttMilestones.ts groups,
// ganttOverlay.ts draws). The scale picked in frappe's mode
// <select> is saved in `ganttViewMode`; unset, it follows the date span.

import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {useIntl} from 'react-intl'

import {DatePropertyType} from '../../properties/types'
import mutator from '../../mutator'
import {Board, IPropertyTemplate} from '../../blocks/board'
import {BoardView, createBoardView, ISortOption} from '../../blocks/boardView'
import {Card} from '../../blocks/card'
import {DateProperty} from '../../properties/date/date'
import propsRegistry from '../../properties'
import {Constants, Permission} from '../../constants'
import {useHasCurrentBoardPermissions} from '../../hooks/permissions'
import {useAppDispatch, useAppSelector} from '../../store/hooks'
import {updateView} from '../../store/views'
import {getBoardUsers} from '../../store/users'
import {sortCards} from '../../store/cards'
import {getLastCommentByCard} from '../../store/comments'
import {IUser} from '../../user'
import SortDownIcon from '../../widgets/icons/sortDown'
import SortUpIcon from '../../widgets/icons/sortUp'
import PropertyValueElement from '../propertyValueElement'

// Pull frappe-gantt from a vendored ESM bundle inside the project rather
// than the npm package — the published package's `exports` map confuses
// webpack interop in the Mattermost plugin host. See frappe-gantt.vendor.js
// for full context.
import GanttImport, {GanttTask} from './frappe-gantt.vendor.js'
import GanttMiniMap, {GANTT_RENDERED_EVENT} from './ganttMiniMap'
import {buildMilestoneLayout, MilestoneLayout} from './ganttMilestones'
import {aggregateMilestoneValues, isEmptyPropertyValue, nextGanttSort, PanelAggregate} from './ganttPanel'
import {
    drawMilestoneLayer,
    GanttInstance,
    holidaysForViewMode,
    MilestoneMarkerSpec,
    scrollGanttToToday,
    switchGanttViewMode,
} from './ganttOverlay'
import {autoGanttViewModeForTasks, GanttViewModeName, isGanttViewMode, parseGanttDate} from './ganttViewMode'

import './frappe-gantt.vendor.css'
import './ganttView.scss'

type GanttCtorType = new (
    wrapper: HTMLElement | string,
    tasks: GanttTask[],
    options?: ConstructorParameters<typeof GanttImport>[2],
) => InstanceType<typeof GanttImport>

// Resolve lazily so a surprise interop shape can degrade just the timeline
// view without breaking the rest of the plugin.
function resolveGanttCtor(): GanttCtorType | null {
    const mod: any = GanttImport
    const candidates: any[] = [mod, mod?.default, mod?.default?.default]
    for (const c of candidates) {
        if (typeof c === 'function') {
            return c as GanttCtorType
        }
    }
    return null
}

// Frappe-gantt layout constants — kept in sync with `defaults.js` in the
// vendored bundle. We read them here so the side panel rows can align
// pixel-perfectly with the SVG bars without monkey-patching frappe's CSS.
const FRAPPE_BAR_HEIGHT = 30
const FRAPPE_PADDING = 18
const FRAPPE_UPPER_HEADER = 45
const FRAPPE_LOWER_HEADER = 30
const FRAPPE_HEADER_HEIGHT = FRAPPE_UPPER_HEADER + FRAPPE_LOWER_HEADER + 10
const ROW_HEIGHT = FRAPPE_BAR_HEIGHT + FRAPPE_PADDING

// Width defaults for the resizable side-panel columns. Width per property is
// stored in `activeView.fields.columnWidths`, the same place the Table view
// stores it, so unsetting / hiding a property keeps the user's prior choice.
const DEFAULT_SIDE_COLUMN_WIDTH = 150
const DEFAULT_TITLE_COLUMN_WIDTH = 200
const MIN_SIDE_COLUMN_WIDTH = 60

type Props = {
    board: Board
    cards: Card[]
    activeView: BoardView
    readonly: boolean
    dateDisplayProperty?: IPropertyTemplate
    showCard: (cardId: string) => void
}

const timeZoneOffset = (date: number): number => {
    return new Date(date).getTimezoneOffset() * 60 * 1000
}

// Match the Calendar view's date encoding so bars dragged here read back the
// same way they would after edit-in-place from a date picker.
function createDatePropertyFromGanttDates(start: Date, end: Date): DateProperty {
    const startNoon = new Date(start)
    startNoon.setHours(12, 0, 0, 0)
    const endNoon = new Date(end)
    endNoon.setHours(12, 0, 0, 0)

    const dateFrom = startNoon.getTime() - timeZoneOffset(startNoon.getTime())
    const dateTo = endNoon.getTime() - timeZoneOffset(endNoon.getTime())

    const dateProperty: DateProperty = {from: dateFrom}
    if (dateTo !== dateFrom) {
        dateProperty.to = dateTo
    }
    return dateProperty
}

// True when the card's currently stored date value already encodes the same
// from/to as `next`. Used to skip mutator calls that would otherwise emit
// a no-op block update — every such update lands as a fresh entry in the
// card history, which is what produced the long "5/3 → 5/4 → 5/4 → 5/4"
// chains when commit fired more than once for a single drag.
function isSameDateValue(rawCurrent: unknown, next: DateProperty): boolean {
    if (typeof rawCurrent !== 'string' || rawCurrent === '') {
        return false
    }
    try {
        const cur = JSON.parse(rawCurrent)
        if (!cur || typeof cur.from !== 'number') {
            return false
        }
        if (cur.from !== next.from) {
            return false
        }
        const curTo = typeof cur.to === 'number' ? cur.to : undefined
        const nextTo = typeof next.to === 'number' ? next.to : undefined
        return curTo === nextTo
    } catch {
        return false
    }
}

const formatYMD = (d: Date): string => {
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    return `${y}-${m}-${day}`
}

// Pull a list of card IDs out of a single card's task / multiTask property.
// For "Linked by" this is the list of *children* of the card — the cards
// that should shift when this one is dragged, and the cards that should be
// drawn with this one as their predecessor on the gantt. For "Milestones"
// it is the list of cards this one is a milestone of.
function readTaskIds(card: Card, prop?: IPropertyTemplate): string[] {
    if (!prop) {
        return []
    }
    const v = card.fields.properties[prop.id]
    if (typeof v === 'string') {
        return v ? [v] : []
    }
    if (Array.isArray(v)) {
        return v.filter((x: unknown): x is string => typeof x === 'string')
    }
    return []
}

// Resolve the color class to apply to a card's bar. Reads the chosen
// option of the configured `colorPropertyId` (must be a select property)
// and returns the option's `propColor*` class. Returns empty string when
// nothing is configured or no option is selected, leaving the bar with
// its default appearance.
function resolveBarColorClass(card: Card, colorProperty?: IPropertyTemplate): string {
    if (!colorProperty || colorProperty.type !== 'select') {
        return ''
    }
    const raw = card.fields.properties[colorProperty.id]
    if (!raw || typeof raw !== 'string') {
        return ''
    }
    const option = colorProperty.options.find((o) => o.id === raw)
    if (!option || !option.color) {
        return ''
    }
    // Single CSS class — frappe-gantt feeds `custom_class` directly into
    // `classList.add()`, which throws on whitespace. Joins the namespace
    // and the propColor* token with a dash.
    return `gantt-bar-color-${option.color}`
}

// Render one card's properties as a sequence of label/value rows for the
// popup. Resolves person ids to usernames, select option ids to labels,
// task ids to titles and dates to locale strings — that lets the popup
// show the same human-readable text the rest of the UI does.
function formatPopupValue(
    raw: unknown,
    template: IPropertyTemplate,
    cardsById: Map<string, Card>,
    boardUsers: {[id: string]: IUser},
): string {
    if (raw === undefined || raw === null || raw === '') {
        return ''
    }
    if (Array.isArray(raw) && raw.length === 0) {
        return ''
    }
    const arrify = (v: unknown): string[] => (Array.isArray(v) ? v as string[] : [v as string])

    switch (template.type) {
    case 'select':
    case 'multiSelect':
        return arrify(raw).map((id) => template.options.find((o) => o.id === id)?.value || id).join(', ')
    case 'person':
    case 'multiPerson':
    case 'personNotify':
    case 'multiPersonNotify':
    case 'createdBy':
    case 'updatedBy':
        return arrify(raw).map((id) => boardUsers[id]?.username || id).join(', ')
    case 'task':
    case 'multiTask':
        return arrify(raw).map((id) => cardsById.get(id)?.title || id).join(', ')
    case 'date':
    case 'deadline': {
        if (typeof raw !== 'string') {
            return String(raw)
        }
        try {
            const obj = JSON.parse(raw)
            if (typeof obj.from === 'number') {
                let s = new Date(obj.from).toLocaleDateString()
                if (typeof obj.to === 'number') {
                    s += ' → ' + new Date(obj.to).toLocaleDateString()
                }
                return s
            }
        } catch {
            // fall through
        }
        return raw
    }
    case 'createdTime':
    case 'updatedTime': {
        const ms = Number(raw)
        return isFinite(ms) && ms > 0 ? new Date(ms).toLocaleString() : ''
    }
    case 'checkbox':
        return raw === 'true' || raw === true ? '✔' : '✗'
    default:
        return Array.isArray(raw) ? raw.join(', ') : String(raw)
    }
}

// Read a card's progress percent (0-100). Returns 0 when the value is
// missing or unparseable; clamps out-of-range values to the [0, 100]
// window so frappe-gantt always gets sane input.
function readProgress(card: Card, prop?: IPropertyTemplate): number {
    if (!prop) {
        return 0
    }
    const raw = card.fields.properties[prop.id]
    if (raw === undefined || raw === null || raw === '') {
        return 0
    }
    const n = Number(Array.isArray(raw) ? raw[0] : raw)
    if (!isFinite(n)) {
        return 0
    }
    if (n < 0) {
        return 0
    }
    if (n > 100) {
        return 100
    }
    return n
}

const GanttView = (props: Props): JSX.Element|null => {
    const {board, activeView, dateDisplayProperty, readonly, showCard} = props
    const intl = useIntl()
    const untitledLabel = intl.formatMessage({id: 'CalendarCard.untitled', defaultMessage: 'Untitled'})
    const dispatch = useAppDispatch()
    const containerRef = useRef<HTMLDivElement | null>(null)
    const ganttRef = useRef<GanttInstance | null>(null)
    // Inner element of the side panel that we shift programmatically to
    // mirror the chart's vertical scroll (bars and side rows must stay
    // aligned even when the user scrolls down past the viewport).
    const sidePanelInnerRef = useRef<HTMLDivElement | null>(null)
    // Tracks the structural signature the current Gantt instance was built
    // for. When it changes we tear down + rebuild; otherwise we apply
    // incremental `update_task` calls so the chart doesn't flicker on every
    // keystroke or drag.
    const builtSignatureRef = useRef<string>('')
    // frappe-gantt fires `date_change` continuously while the user drags
    // or resizes a bar. Committing to the server on every event triggers
    // a websocket round-trip → bar.refresh() → drag aborts. We instead
    // stash the latest in-flight values and only commit on mouseup.
    const pendingDragRef = useRef<{taskId: string, start: Date, end: Date} | null>(null)
    // Latest commit handler — refreshed every render so the document-
    // level mouseup listener captured below picks up new dependencies
    // (cards, linkedBy, etc.) without being torn down.
    const commitDragChangeRef = useRef<(taskId: string, start: Date, end: Date) => void>(() => {})
    // Per-task `start|end|name|progress|class` last pushed into the chart, so the
    // incremental path only refreshes bars whose data changed (each frappe
    // `bar.refresh()` rebuilds the bar and re-binds its listeners).
    const syncedTasksRef = useRef<Map<string, string>>(new Map())
    // Scale currently on screen, per view. Rebuilds (data / property
    // changes) reuse it instead of resetting; it also holds the user's pick
    // on read-only boards, where it isn't saved to the view.
    const shownViewModeRef = useRef<{viewId: string, mode: GanttViewModeName} | null>(null)
    // Handlers refreshed every render and read by listeners / frappe
    // callbacks bound at chart-build time.
    const onViewModePickedRef = useRef<(mode: string) => void>(() => {})
    const drawMilestonesRef = useRef<(gantt: GanttInstance) => void>(() => {})
    // Marker key the milestone layer was last drawn for.
    const drawnMarkersKeyRef = useRef<string | null>(null)
    const milestonePopupHtmlRef = useRef<(cardId: string) => string>(() => '')
    const parentMilestonesHtmlRef = useRef<(parentId: string) => string>(() => '')
    const clearHoverRowRef = useRef<() => void>(() => {})
    // `boardId/viewId` the chart last scrolled to today for.
    const initialScrollKeyRef = useRef('')

    const isEditable = !readonly && Boolean(dateDisplayProperty) &&
        !propsRegistry.get(dateDisplayProperty!.type).isReadOnly
    // Saving view settings needs the same permission the server checks for
    // patching the view block.
    const canManageCards = useHasCurrentBoardPermissions([Permission.ManageBoardCards])
    const canSaveViewSettings = !readonly && canManageCards

    const linkedByProperty = useMemo<IPropertyTemplate | undefined>(() => {
        const id = activeView.fields.linkedByPropertyId
        if (!id) {
            return undefined
        }
        return board.cardProperties.find((p) => p.id === id)
    }, [board.cardProperties, activeView.fields.linkedByPropertyId])

    const progressProperty = useMemo<IPropertyTemplate | undefined>(() => {
        const id = activeView.fields.progressPropertyId
        if (!id) {
            return undefined
        }
        return board.cardProperties.find((p) => p.id === id)
    }, [board.cardProperties, activeView.fields.progressPropertyId])

    const colorProperty = useMemo<IPropertyTemplate | undefined>(() => {
        const id = activeView.fields.colorPropertyId
        if (!id) {
            return undefined
        }
        return board.cardProperties.find((p) => p.id === id)
    }, [board.cardProperties, activeView.fields.colorPropertyId])

    const milestoneOfProperty = useMemo<IPropertyTemplate | undefined>(() => {
        const id = activeView.fields.milestoneOfPropertyId
        if (!id) {
            return undefined
        }
        return board.cardProperties.find((p) => p.id === id && (p.type === 'task' || p.type === 'multiTask'))
    }, [board.cardProperties, activeView.fields.milestoneOfPropertyId])

    const boardUsers = useAppSelector<{[id: string]: IUser}>(getBoardUsers)
    const lastCommentByCard = useAppSelector(getLastCommentByCard)

    // Header-click sort. Saved to the view's sortOptions when the user may
    // edit it (the store then hands us sorted cards); otherwise kept here and
    // applied locally with the store's own comparator.
    const [localSort, setLocalSort] = useState<ISortOption | null>(null)
    const viewSortOptions = activeView.fields.sortOptions
    const currentSort: ISortOption | undefined = (!canSaveViewSettings && localSort) || viewSortOptions[viewSortOptions.length - 1]
    const cards = useMemo<Card[]>(() => {
        if (canSaveViewSettings || !localSort) {
            return props.cards
        }
        const view = {...activeView, fields: {...activeView.fields, sortOptions: [localSort]}}
        return sortCards(props.cards.slice(), lastCommentByCard, board, view, boardUsers)
    }, [props.cards, canSaveViewSettings, localSort, activeView, lastCommentByCard, board, boardUsers])

    // Refs that track the latest cards / users / showCard handler so the
    // popup_func closure (created at chart-build time) always reads fresh
    // data without forcing a rebuild on every store update.
    const cardsRef = useRef<Card[]>(cards)
    const boardUsersRef = useRef<{[id: string]: IUser}>(boardUsers)
    const showCardRef = useRef(showCard)
    cardsRef.current = cards
    boardUsersRef.current = boardUsers
    showCardRef.current = showCard

    // Live overrides for column widths during an active resize drag. Cleared
    // when the drag commits or is cancelled. Storing the value here means the
    // dispatched view update doesn't have to land before the next paint —
    // the cell renders the in-flight width directly.
    const [liveColumnWidths, setLiveColumnWidths] = useState<Record<string, number>>({})
    // Set while a column resize is in progress (and for the click that
    // follows its pointerup) so the header's click-to-sort ignores it.
    const resizingRef = useRef(false)

    const getStoredColumnWidth = useCallback((id: string): number => {
        const stored = activeView.fields.columnWidths?.[id]
        if (stored && stored > 0) {
            return stored
        }
        return id === Constants.titleColumnId ? DEFAULT_TITLE_COLUMN_WIDTH : DEFAULT_SIDE_COLUMN_WIDTH
    }, [activeView.fields.columnWidths])

    const getEffectiveColumnWidth = useCallback((id: string): number => {
        const live = liveColumnWidths[id]
        return live !== undefined ? live : getStoredColumnWidth(id)
    }, [liveColumnWidths, getStoredColumnWidth])

    const startColumnResize = useCallback((event: React.PointerEvent<HTMLDivElement>, columnId: string) => {
        // Only react to primary pointer (left mouse / single-finger touch).
        if (event.button !== undefined && event.button !== 0) {
            return
        }
        event.preventDefault()
        event.stopPropagation()
        resizingRef.current = true

        const startX = event.clientX
        const startWidth = getEffectiveColumnWidth(columnId)

        const computeWidth = (clientX: number): number =>
            Math.max(MIN_SIDE_COLUMN_WIDTH, startWidth + (clientX - startX))

        const onPointerMove = (ev: PointerEvent) => {
            setLiveColumnWidths((prev) => ({...prev, [columnId]: computeWidth(ev.clientX)}))
        }
        const onPointerUp = (ev: PointerEvent) => {
            document.removeEventListener('pointermove', onPointerMove)
            document.removeEventListener('pointerup', onPointerUp)
            document.removeEventListener('pointercancel', onPointerUp)
            document.body.style.userSelect = ''
            window.setTimeout(() => {
                resizingRef.current = false
            }, 0)

            const finalWidth = computeWidth(ev.clientX)
            if (!canSaveViewSettings) {
                // Read-only: keep the width for this session only.
                setLiveColumnWidths((prev) => ({...prev, [columnId]: finalWidth}))
                return
            }
            const previousStored = activeView.fields.columnWidths?.[columnId] ?? 0
            // Drop the live override before dispatching so the cell falls back
            // to the stored value once the view update lands.
            setLiveColumnWidths((prev) => {
                if (!(columnId in prev)) {
                    return prev
                }
                const next = {...prev}
                delete next[columnId]
                return next
            })
            if (finalWidth === previousStored) {
                return
            }
            const nextWidths = {...(activeView.fields.columnWidths || {}), [columnId]: finalWidth}
            const newView = createBoardView(activeView)
            newView.fields.columnWidths = nextWidths
            dispatch(updateView(newView))
            mutator.updateBlock(board.id, newView, activeView, 'resize column').catch(() => {
                dispatch(updateView(activeView))
            })
        }
        document.addEventListener('pointermove', onPointerMove)
        document.addEventListener('pointerup', onPointerUp)
        document.addEventListener('pointercancel', onPointerUp)
        // Suppress accidental text selection while dragging.
        document.body.style.userSelect = 'none'
    }, [activeView, board.id, dispatch, getEffectiveColumnWidth, canSaveViewSettings])

    // Visible properties from the view config, minus the title (drawn as the
    // panel's Name column when it is in visiblePropertyIds) and the
    // synthetic badges column (no card representation).
    const sidePropertyTemplates = useMemo<IPropertyTemplate[]>(() => {
        const ids = activeView.fields.visiblePropertyIds
        if (!ids || ids.length === 0) {
            return []
        }
        return ids
            .filter((id) => id !== Constants.titleColumnId && id !== Constants.badgesColumnId)
            .map((id) => board.cardProperties.find((p) => p.id === id))
            .filter((t): t is IPropertyTemplate => Boolean(t))
    }, [board.cardProperties, activeView.fields.visiblePropertyIds])

    // Which cards are milestones of which row (see ganttMilestones.ts).
    // Null when "Milestones" is unset, leaving every card a row.
    const milestoneLayout = useMemo<MilestoneLayout | null>(() => {
        if (!milestoneOfProperty || !dateDisplayProperty) {
            return null
        }
        const dateProp = propsRegistry.get(dateDisplayProperty.type)
        if (!(dateProp instanceof DatePropertyType)) {
            return null
        }
        return buildMilestoneLayout(cards.map((card) => {
            const raw = card.fields.properties[dateDisplayProperty.id]
            const dateFrom = dateProp.getDateFrom(raw, card)
            const dateTo = dateFrom ? dateProp.getDateTo(raw, card) : undefined
            return {
                id: card.id,
                parentIds: readTaskIds(card, milestoneOfProperty),
                hasOwnDate: Boolean(dateFrom),
                start: dateFrom?.getTime(),
                end: dateTo?.getTime(),
            }
        }))
    }, [cards, milestoneOfProperty, dateDisplayProperty])

    // Tasks fed to frappe-gantt: every card with a usable start date for the
    // Display-by property, minus cards drawn as milestones on another row;
    // a row without its own date spans its milestones. The dependency edges
    // come from inverting the Linked-by relation: each parent card's
    // `linkedBy` field lists its children, which translates to
    // "child.dependencies = [..., parent.id]" in frappe-gantt's vocabulary.
    // We restrict to ids visible on the chart so we don't draw arrows
    // pointing at off-chart cards (milestone cards included).
    const ganttTasks = useMemo<GanttTask[]>(() => {
        if (!dateDisplayProperty) {
            return []
        }
        const dateProp = propsRegistry.get(dateDisplayProperty.type)
        if (!(dateProp instanceof DatePropertyType)) {
            return []
        }

        const built: GanttTask[] = []
        for (const card of cards) {
            if (milestoneLayout?.hiddenIds.has(card.id)) {
                continue
            }
            const raw = card.fields.properties[dateDisplayProperty.id]
            let dateFrom = dateProp.getDateFrom(raw, card)
            let dateTo = dateFrom ? dateProp.getDateTo(raw, card) : undefined
            if (!dateFrom) {
                const span = milestoneLayout?.derivedSpans.get(card.id)
                if (!span) {
                    continue
                }
                dateFrom = new Date(span.start)
                dateTo = new Date(span.end)
            }
            dateTo = dateTo || new Date(dateFrom)
            const icon = card.fields?.icon
            const baseTitle = card.title || intl.formatMessage({id: 'CalendarCard.untitled', defaultMessage: 'Untitled'})
            built.push({
                id: card.id,
                name: icon ? `${icon} ${baseTitle}` : baseTitle,
                start: formatYMD(dateFrom),
                end: formatYMD(dateTo),
                progress: readProgress(card, progressProperty),
                custom_class: resolveBarColorClass(card, colorProperty) || undefined,
            })
        }

        if (!linkedByProperty) {
            return built
        }
        // Build child-id → [parent ids] map by walking parents once.
        const inChart = new Set(built.map((t) => t.id))
        const parentsByChild = new Map<string, string[]>()
        for (const card of cards) {
            if (!inChart.has(card.id)) {
                continue
            }
            for (const childId of readTaskIds(card, linkedByProperty)) {
                if (!inChart.has(childId) || childId === card.id) {
                    continue
                }
                const arr = parentsByChild.get(childId) || []
                arr.push(card.id)
                parentsByChild.set(childId, arr)
            }
        }
        return built.map((t) => ({
            ...t,
            dependencies: (parentsByChild.get(t.id) || []).join(','),
        }))
    }, [cards, dateDisplayProperty, linkedByProperty, progressProperty, colorProperty, milestoneLayout, intl])

    // Diamonds and segments to draw, resolved to colour classes and the
    // dates the overlay positions them at.
    const milestoneMarkers = useMemo<MilestoneMarkerSpec[]>(() => {
        if (!milestoneLayout) {
            return []
        }
        const cardsById = new Map<string, Card>(cards.map((c) => [c.id, c]))
        const specs: MilestoneMarkerSpec[] = []
        milestoneLayout.markersByParent.forEach((list) => {
            for (const m of list) {
                const child = cardsById.get(m.cardId)
                if (!child) {
                    continue
                }
                const s = new Date(m.start)
                const e = new Date(m.end)
                const isSegment = m.kind === 'segment'
                specs.push({
                    cardId: m.cardId,
                    parentId: m.parentId,
                    kind: m.kind,
                    start: new Date(s.getFullYear(), s.getMonth(), s.getDate(), isSegment ? 0 : 12),
                    end: isSegment ? new Date(e.getFullYear(), e.getMonth(), e.getDate() + 1) : new Date(s.getFullYear(), s.getMonth(), s.getDate(), 12),
                    colorClass: resolveBarColorClass(child, colorProperty),
                    label: isSegment ? child.title || untitledLabel : '',
                })
            }
        })
        return specs
    }, [milestoneLayout, cards, colorProperty, untitledLabel])

    // Content signature of the markers: unrelated card edits yield a new
    // array but the same key, so the layer isn't redrawn for them.
    const milestoneMarkersKey = useMemo(() => milestoneMarkers.map((m) => (
        `${m.cardId}|${m.parentId}|${m.kind}|${m.start.getTime()}|${m.end.getTime()}|${m.colorClass}|${m.label}`
    )).join(';'), [milestoneMarkers])

    // Scale: the one on screen for this view (kept across rebuilds), else
    // the saved one, else derived from the date span of the rows.
    const savedViewMode = isGanttViewMode(activeView.fields.ganttViewMode) ? activeView.fields.ganttViewMode : undefined
    const autoViewMode = useMemo(() => autoGanttViewModeForTasks(ganttTasks), [ganttTasks])
    const autoViewModeRef = useRef<GanttViewModeName>(autoViewMode)
    autoViewModeRef.current = autoViewMode

    // Signature that captures everything frappe-gantt needs a full rebuild
    // for: which cards are visible, in what order, and which arrows connect
    // them. Changes in start/end dates / progress / colour do NOT change
    // the signature, so the common cases (drag-to-reschedule, editing a
    // value in the side panel) avoid a teardown + rebuild — that was the
    // source of the on-drag flicker.
    const structuralSignature = useMemo(() => (
        ganttTasks.map((t) => `${t.id}@${t.dependencies || ''}`).join(';')
    ), [ganttTasks])

    // Full structural rebuild. Triggered by signature change or by switching
    // properties / readonly state. Saves the inner scroll position around
    // the rebuild so the user's viewport stays where they left it.
    useEffect(() => {
        const el = containerRef.current
        if (!el) {
            return undefined
        }
        if (ganttTasks.length === 0) {
            el.innerHTML = ''
            ganttRef.current = null
            builtSignatureRef.current = ''
            return undefined
        }

        const Ctor = resolveGanttCtor()
        if (!Ctor) {
            const mod: any = GanttImport
            // eslint-disable-next-line no-console
            console.error('frappe-gantt constructor unavailable; module shape:', {
                modType: typeof mod,
                modKeys: mod && typeof mod === 'object' ? Object.keys(mod) : null,
                defaultType: typeof mod?.default,
            })
            return undefined
        }

        const prevInner = el.querySelector('.gantt-container') as HTMLElement | null
        const prevScrollLeft = prevInner?.scrollLeft ?? 0
        const prevScrollTop = prevInner?.scrollTop ?? 0

        el.innerHTML = ''

        const shown = shownViewModeRef.current
        const viewMode: GanttViewModeName = (shown && shown.viewId === activeView.id) ? shown.mode : (savedViewMode || autoViewMode)
        shownViewModeRef.current = {viewId: activeView.id, mode: viewMode}

        const gantt = new Ctor(el, ganttTasks, {
            view_mode: viewMode,
            view_mode_select: true,
            today_button: true,
            readonly: !isEditable,
            readonly_progress: true,
            infinite_padding: true,
            holidays: holidaysForViewMode(viewMode),
            // No scroll from frappe: its smooth 'today' scroll at
            // construction gets cancelled in the plugin host. The first
            // display of a view scrolls to today (effect below); rebuilds
            // restore the previous viewport.
            scroll_to: '',
            // Runs after every frappe render (this constructor included):
            // `render()` wipes the SVG, so redraw the milestone layer, and
            // tell the minimap to re-read bars (scale switches and padding
            // extensions re-render in place).
            on_render: (g) => {
                clearHoverRowRef.current()
                drawMilestonesRef.current(g)
                el.dispatchEvent(new CustomEvent(GANTT_RENDERED_EVENT))
            },
            popup: ({task, add_action: addAction}) => {
                if (isMilestonePopupTask(task)) {
                    return milestonePopupHtmlRef.current(task.id)
                }
                const liveCards = cardsRef.current
                const liveUsers = boardUsersRef.current
                const card = liveCards.find((c) => c.id === task.id)
                if (!card) {
                    return `<div class="GanttPopup"><div class="GanttPopup__title">${escapeHtml(task.name || '')}</div></div>`
                }

                const cardsById = new Map<string, Card>(liveCards.map((c) => [c.id, c]))
                const titleText = card.title || intl.formatMessage({id: 'CalendarCard.untitled', defaultMessage: 'Untitled'})
                const titleHtml = `${card.fields?.icon ? escapeHtml(card.fields.icon) + ' ' : ''}${escapeHtml(titleText)}`

                // Render every property that has a non-empty value. Skips
                // computed types (createdTime/updatedTime) only when their
                // value isn't set; otherwise they round-trip to ms.
                const rows: string[] = []
                for (const template of board.cardProperties) {
                    const raw = card.fields.properties[template.id]
                    const text = formatPopupValue(raw, template, cardsById, liveUsers)
                    if (!text) {
                        continue
                    }
                    rows.push(
                        `<div class="GanttPopup__row">` +
                        `<span class="GanttPopup__label">${escapeHtml(template.name)}</span>` +
                        `<span class="GanttPopup__value">${escapeHtml(text)}</span>` +
                        `</div>`,
                    )
                }

                addAction(
                    intl.formatMessage({id: 'GanttView.popup-open', defaultMessage: 'Open task'}),
                    () => showCardRef.current(task.id),
                )

                return (
                    `<div class="GanttPopup">` +
                    `<div class="GanttPopup__title">${titleHtml}</div>` +
                    (rows.length > 0 ? `<div class="GanttPopup__rows">${rows.join('')}</div>` : '') +
                    parentMilestonesHtmlRef.current(task.id) +
                    `</div>`
                )
            },
            // Single click is a no-op: opening the card on every click made
            // drag/resize impossible because the click handler also fired on
            // mousedown. Use double-click to open instead.
            on_click: () => {},
            on_double_click: (task) => {
                showCard(task.id)
            },
            on_date_change: (task, start, end) => {
                // Don't commit yet — frappe-gantt fires this continuously
                // during drag. Stash the latest values; the document-level
                // mouseup handler commits once when the user releases.
                pendingDragRef.current = {taskId: task.id, start, end}
            },
        })
        ganttRef.current = gantt
        builtSignatureRef.current = structuralSignature
        syncedTasksRef.current = new Map(ganttTasks.map((t) => [t.id, taskSyncKey(t)]))

        // frappe's mode <select> would call `change_view_mode(mode, true)`,
        // which keeps the old scale's date range and pixel offset. Catch
        // the change in the capture phase (before frappe's own listener on
        // the <select>) and switch / persist it ourselves.
        const onSelectChange = (e: Event) => {
            const target = e.target
            if (!(target instanceof HTMLSelectElement) || !target.classList.contains('viewmode-select')) {
                return
            }
            e.stopPropagation()
            onViewModePickedRef.current(target.value)
        }
        el.addEventListener('change', onSelectChange, true)

        // Restore scroll on the freshly built inner container.
        const newInner = el.querySelector('.gantt-container') as HTMLElement | null
        if (newInner && prevInner) {
            newInner.scrollLeft = prevScrollLeft
            newInner.scrollTop = prevScrollTop
        }
        // After scroll is restored, mirror it onto the side panel so the
        // first paint already aligns.
        if (newInner && sidePanelInnerRef.current) {
            sidePanelInnerRef.current.style.top = `${-(newInner.scrollTop || 0)}px`
        }

        return () => {
            el.removeEventListener('change', onSelectChange, true)
            ganttRef.current = null
            el.innerHTML = ''
            builtSignatureRef.current = ''
        }
        // Deps are intentionally structural only: data-only changes go
        // through the incremental path below, the scale through
        // switchGanttViewMode.
    }, [structuralSignature, isEditable, dateDisplayProperty?.id, linkedByProperty?.id])

    // Incremental data sync — applies date / name / progress updates to
    // bars in the already-mounted chart without a full rebuild. Only bars
    // whose data changed are touched; `_start` / `_end` are passed along
    // because frappe's `bar.refresh()` keeps the cached ones otherwise and
    // the bar wouldn't move.
    useEffect(() => {
        const gantt = ganttRef.current
        if (!gantt) {
            return
        }
        if (structuralSignature !== builtSignatureRef.current) {
            return
        }
        const synced = syncedTasksRef.current
        const draggingId = pendingDragRef.current?.taskId
        let refreshed = false
        for (const t of ganttTasks) {
            // Don't refresh the bar that's currently being dragged —
            // bar.refresh() rebuilds the SVG group and detaches the live
            // mousemove listener, killing the drag.
            if (draggingId && t.id === draggingId) {
                continue
            }
            const key = taskSyncKey(t)
            if (synced.get(t.id) === key) {
                continue
            }
            const start = parseGanttDate(t.start)
            const end = parseGanttDate(t.end)
            if (!start || !end) {
                continue
            }
            try {
                // frappe's refresh only *adds* custom_class, so drop the
                // previous Color-by class first.
                const group = gantt.get_bar(t.id)?.group
                if (group) {
                    Array.from(group.classList).filter((c) => c.startsWith('gantt-bar-color-')).forEach((c) => group.classList.remove(c))
                }
                gantt.update_task(t.id, {
                    start: t.start,
                    end: t.end,
                    name: t.name,
                    progress: t.progress,
                    custom_class: t.custom_class,
                    _start: start,
                    // frappe's end is exclusive: midnight after the last day.
                    _end: new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1),
                })
                gantt.get_bar(t.id)?.update_arrow_position()
                synced.set(t.id, key)
                refreshed = true
            } catch {
                // update_task throws on unknown ids; the next structural
                // rebuild will reconcile.
            }
        }

        // Milestones: redraw when their data changed, or when a refreshed
        // bar came back with its title re-centred over a segment band.
        // Full renders (rebuild, scale switch, padding extension) redraw
        // via `on_render`.
        if (refreshed || drawnMarkersKeyRef.current !== milestoneMarkersKey) {
            drawMilestonesRef.current(gantt)
        }
        if (refreshed) {
            // Let the minimap re-read moved / recoloured bars.
            containerRef.current?.dispatchEvent(new CustomEvent(GANTT_RENDERED_EVENT))
        }
    }, [ganttTasks, structuralSignature, milestoneMarkersKey])

    // Follow the saved scale when it changes from outside the chart (undo,
    // another client, switching to another Timeline view). Our own pick
    // round-trips as a no-op because the chart already shows it.
    useEffect(() => {
        const gantt = ganttRef.current
        if (!gantt) {
            return
        }
        const target = savedViewMode || autoViewModeRef.current
        const shown = shownViewModeRef.current
        if (shown && shown.viewId === activeView.id && shown.mode === target) {
            return
        }
        shownViewModeRef.current = {viewId: activeView.id, mode: target}
        switchGanttViewMode(gantt, target)
    }, [activeView.id, savedViewMode])

    // First display of a board / view starts at today, in whatever scale it
    // opens with. Applied instantly and re-applied on resizes for 1.5s while
    // the layout settles (or until the user scrolls / clicks the chart).
    useEffect(() => {
        const gantt = ganttRef.current
        const key = `${board.id}/${activeView.id}`
        if (!gantt || initialScrollKeyRef.current === key) {
            return undefined
        }
        const scroller = gantt.$container
        let settleTimer: number | undefined
        let ro: ResizeObserver | null = null
        const stop = () => {
            ro?.disconnect()
            scroller.removeEventListener('wheel', stop)
            scroller.removeEventListener('pointerdown', stop)
            scroller.removeEventListener('keydown', stop)
        }
        const apply = () => {
            if (scroller.clientWidth === 0) {
                return
            }
            scrollGanttToToday(gantt)
            // Marked only once it really scrolled, so a chart first built
            // while hidden (zero width) still gets it on a later pass.
            initialScrollKeyRef.current = key
            if (settleTimer === undefined) {
                settleTimer = window.setTimeout(stop, 1500)
            }
        }
        apply()
        ro = new ResizeObserver(apply)
        ro.observe(scroller)
        scroller.addEventListener('wheel', stop, {passive: true})
        scroller.addEventListener('pointerdown', stop)
        scroller.addEventListener('keydown', stop)
        return () => {
            stop()
            if (settleTimer !== undefined) {
                clearTimeout(settleTimer)
            }
        }
    }, [board.id, activeView.id, structuralSignature])

    // Scale picked in frappe's <select>: switch in place (no rebuild) and
    // save it to the view when the user may edit it.
    onViewModePickedRef.current = (value: string) => {
        if (!isGanttViewMode(value)) {
            return
        }
        const gantt = ganttRef.current
        if (gantt) {
            switchGanttViewMode(gantt, value)
        }
        shownViewModeRef.current = {viewId: activeView.id, mode: value}
        if (canSaveViewSettings && value !== activeView.fields.ganttViewMode) {
            mutator.changeViewGanttViewMode(activeView.boardId, activeView.id, activeView.fields.ganttViewMode, value)
        }
    }

    drawMilestonesRef.current = (gantt: GanttInstance) => {
        drawnMarkersKeyRef.current = milestoneMarkersKey
        drawMilestoneLayer(gantt, milestoneMarkers, {
            onEnter: (marker, anchor, target) => {
                const task: MilestonePopupTask = {id: marker.cardId, name: '', start: '', end: '', milestoneOf: marker.parentId}
                gantt.show_popup({x: anchor.x, y: anchor.y, task, target})
            },
            onLeave: () => gantt.hide_popup(),
            onClick: (marker) => {
                gantt.hide_popup()
                showCardRef.current(marker.cardId)
            },
        })
    }

    // Hover popup of a milestone diamond / segment: title, date (range) and
    // the view's visible properties.
    milestonePopupHtmlRef.current = (cardId: string): string => {
        const card = cards.find((c) => c.id === cardId)
        if (!card) {
            return ''
        }
        const cardsById = new Map<string, Card>(cards.map((c) => [c.id, c]))
        const templates = dateDisplayProperty ? [dateDisplayProperty, ...sidePropertyTemplates.filter((p) => p.id !== dateDisplayProperty.id)] : sidePropertyTemplates
        const rows: string[] = []
        for (const template of templates) {
            const text = formatPopupValue(card.fields.properties[template.id], template, cardsById, boardUsers)
            if (text) {
                rows.push(popupRowHtml(escapeHtml(template.name), escapeHtml(text)))
            }
        }
        return (
            `<div class="GanttPopup">` +
            `<div class="GanttPopup__title">${cardTitleHtml(card, untitledLabel)}</div>` +
            (rows.length > 0 ? `<div class="GanttPopup__rows">${rows.join('')}</div>` : '') +
            `</div>`
        )
    }

    // Milestones section of a row's popup, in date order: date (or range
    // for a segment), colour swatch, title and the Color-by value.
    parentMilestonesHtmlRef.current = (parentId: string): string => {
        const markers = milestoneLayout?.markersByParent.get(parentId)
        if (!markers || markers.length === 0) {
            return ''
        }
        const cardsById = new Map<string, Card>(cards.map((c) => [c.id, c]))
        const rows: string[] = []
        for (const m of markers) {
            const child = cardsById.get(m.cardId)
            if (!child) {
                continue
            }
            const colorClass = resolveBarColorClass(child, colorProperty)
            const colorText = colorProperty ? formatPopupValue(child.fields.properties[colorProperty.id], colorProperty, cardsById, boardUsers) : ''
            const value =
                `<span class="GanttPopup__swatch${colorClass ? ' ' + colorClass : ''}"></span>` +
                cardTitleHtml(child, untitledLabel) +
                (colorText ? ` <span class="GanttPopup__muted">· ${escapeHtml(colorText)}</span>` : '')
            const when = m.kind === 'segment' ?
                `${new Date(m.start).toLocaleDateString()} → ${new Date(m.end).toLocaleDateString()}` :
                new Date(m.start).toLocaleDateString()
            rows.push(popupRowHtml(escapeHtml(when), value))
        }
        if (rows.length === 0) {
            return ''
        }
        return (
            `<div class="GanttPopup__section">${escapeHtml(intl.formatMessage({id: 'GanttView.popup-milestones', defaultMessage: 'Milestones'}))}</div>` +
            `<div class="GanttPopup__rows">${rows.join('')}</div>`
        )
    }

    // ---- Side panel: Name + visible properties, editable like the Table ----

    const titleColumnVisible = activeView.fields.visiblePropertyIds.includes(Constants.titleColumnId)
    const showSidePanel = titleColumnVisible || sidePropertyTemplates.length > 0
    const hasRows = ganttTasks.length > 0

    // Same rule as the Table view's cells.
    const canEditCells = canSaveViewSettings

    // Read-only aggregates for a parent row's empty properties, from the
    // cards drawn on it as milestones (number → sum, date → range).
    const panelAggregates = useMemo(() => {
        const out = new Map<string, Map<string, PanelAggregate>>()
        if (!milestoneLayout || sidePropertyTemplates.length === 0) {
            return out
        }
        const byId = new Map<string, Card>(cards.map((c) => [c.id, c]))
        milestoneLayout.membersByParent.forEach((members, parentId) => {
            const parent = byId.get(parentId)
            if (!parent) {
                return
            }
            const perProperty = new Map<string, PanelAggregate>()
            for (const p of sidePropertyTemplates) {
                if (!isEmptyPropertyValue(parent.fields.properties[p.id])) {
                    continue
                }
                const aggregate = aggregateMilestoneValues(p.type, members.map((id) => byId.get(id)?.fields.properties[p.id]))
                if (aggregate) {
                    perProperty.set(p.id, aggregate)
                }
            }
            if (perProperty.size > 0) {
                out.set(parentId, perProperty)
            }
        })
        return out
    }, [milestoneLayout, sidePropertyTemplates, cards])

    // Row hover mirrored between the panel and the chart. Classes are
    // toggled directly: React state would re-render every cell per move.
    const hoverRowRef = useRef(-1)
    const rowCountRef = useRef(0)
    rowCountRef.current = ganttTasks.length
    const setHoverRow = useCallback((index: number) => {
        const prev = hoverRowRef.current
        if (prev === index) {
            return
        }
        hoverRowRef.current = index
        const panel = sidePanelInnerRef.current
        const chartRows = containerRef.current?.querySelectorAll('.gantt .grid .grid-row')
        if (prev >= 0) {
            panel?.querySelector(`[data-row-index="${prev}"]`)?.classList.remove('GanttContainer__props-row--hover')
            chartRows?.[prev]?.classList.remove('gantt-row--hover')
        }
        if (index >= 0) {
            panel?.querySelector(`[data-row-index="${index}"]`)?.classList.add('GanttContainer__props-row--hover')
            chartRows?.[index]?.classList.add('gantt-row--hover')
        }
    }, [])
    clearHoverRowRef.current = () => setHoverRow(-1)

    // Chart side of the hover: row from the pointer's y.
    useEffect(() => {
        const el = containerRef.current
        if (!el || !showSidePanel) {
            return undefined
        }
        const onMove = (e: MouseEvent) => {
            const gantt = ganttRef.current
            if (!gantt || (e.target as Element | null)?.closest('.grid-header, .popup-wrapper')) {
                setHoverRow(-1)
                return
            }
            const y = e.clientY - gantt.$svg.getBoundingClientRect().top - gantt.config.header_height
            const index = Math.floor(y / ROW_HEIGHT)
            setHoverRow(y >= 0 && index < rowCountRef.current ? index : -1)
        }
        const onLeave = () => setHoverRow(-1)
        el.addEventListener('mousemove', onMove)
        el.addEventListener('mouseleave', onLeave)
        return () => {
            el.removeEventListener('mousemove', onMove)
            el.removeEventListener('mouseleave', onLeave)
        }
    }, [showSidePanel, hasRows, setHoverRow])

    // Mirror the chart's vertical scroll onto the side panel so the rows
    // stay aligned with the bars when the user scrolls past the viewport.
    // Re-attaches after every rebuild because frappe-gantt creates a fresh
    // `.gantt-container` element each time. Moves the rows with `top`, not
    // a transform: a transformed ancestor would trap the cell editors'
    // fixed-position dropdowns inside the panel's clip.
    useEffect(() => {
        const chartEl = containerRef.current
        const inner = chartEl?.querySelector('.gantt-container') as HTMLElement | null
        const panelInner = sidePanelInnerRef.current
        if (!inner || !panelInner) {
            return undefined
        }
        const onScroll = () => {
            panelInner.style.top = `${-inner.scrollTop}px`
        }
        // Apply once so initial position is right.
        onScroll()
        inner.addEventListener('scroll', onScroll, {passive: true})
        return () => inner.removeEventListener('scroll', onScroll)
    }, [structuralSignature, showSidePanel])

    // Kill text selection inside the chart entirely. CSS `user-select:
    // none` alone isn't enough — Firefox still selects SVG `<text>` on
    // drag, which then aborts the drag handlers. Cancelling `selectstart`
    // at the wrapper is the only fix that works across browsers.
    useEffect(() => {
        const el = containerRef.current
        if (!el) {
            return undefined
        }
        const handler = (e: Event) => {
            e.preventDefault()
        }
        el.addEventListener('selectstart', handler)
        return () => el.removeEventListener('selectstart', handler)
    }, [])

    // Commit the deferred drag at mouseup. Uses refs so the latest cards /
    // linkedByProperty / dateDisplayProperty are read at the moment the
    // user releases — not at the moment the chart was built.
    commitDragChangeRef.current = (taskId: string, start: Date, end: Date) => {
        if (!dateDisplayProperty) {
            return
        }
        const liveCards = cardsRef.current
        const dragged = liveCards.find((c) => c.id === taskId)
        if (!dragged) {
            return
        }
        const dateProp = propsRegistry.get(dateDisplayProperty.type)
        if (!(dateProp instanceof DatePropertyType)) {
            return
        }

        // Compute delta against the card's CURRENT stored date so we can
        // apply the same shift to descendants without re-reading them
        // after the dragged card's mutator call lands.
        const draggedRaw = dragged.fields.properties[dateDisplayProperty.id]
        const draggedOldFrom = dateProp.getDateFrom(draggedRaw, dragged)
        const deltaMs = draggedOldFrom ? start.getTime() - draggedOldFrom.getTime() : 0

        // Walk parent → children graph BFS-style. Linked-by names a
        // card's children, so we descend through `readTaskIds` of each
        // visited card. The visited set guards against accidental cycles.
        const cascade: Card[] = []
        if (linkedByProperty && deltaMs !== 0) {
            const cardsById = new Map<string, Card>(liveCards.map((c) => [c.id, c]))
            const visited = new Set<string>([dragged.id])
            const queue: string[] = [dragged.id]
            while (queue.length > 0) {
                const curId = queue.shift() as string
                const curCard = cardsById.get(curId)
                if (!curCard) {
                    continue
                }
                for (const childId of readTaskIds(curCard, linkedByProperty)) {
                    if (visited.has(childId)) {
                        continue
                    }
                    const childCard = cardsById.get(childId)
                    if (!childCard) {
                        continue
                    }
                    visited.add(childId)
                    cascade.push(childCard)
                    queue.push(childId)
                }
            }
        }

        // Idempotent commit: if the dragged card's stored value already
        // matches what we'd write, skip the mutator call entirely. This makes
        // commit safe to invoke more than once per drag (e.g. when both
        // mouseup AND pointerup fire on hybrid input devices) without
        // producing extra history entries.
        const draggedNewProp = createDatePropertyFromGanttDates(start, end)
        const draggedNeedsUpdate = !isSameDateValue(draggedRaw, draggedNewProp)

        // Pre-compute cascade updates so we can skip the whole performAsUndoGroup
        // when nothing actually changes — empty undo groups still create an
        // entry in the undo stack and confuse subsequent Cmd-Z behaviour.
        const cascadeUpdates: Array<{card: Card, value: DateProperty}> = []
        for (const dep of cascade) {
            const raw = dep.fields.properties[dateDisplayProperty.id]
            const oldFrom = dateProp.getDateFrom(raw, dep)
            if (!oldFrom) {
                continue
            }
            const oldTo = dateProp.getDateTo(raw, dep)
            const newProp: DateProperty = {from: oldFrom.getTime() + deltaMs}
            if (oldTo) {
                newProp.to = oldTo.getTime() + deltaMs
            }
            if (!isSameDateValue(raw, newProp)) {
                cascadeUpdates.push({card: dep, value: newProp})
            }
        }

        if (!draggedNeedsUpdate && cascadeUpdates.length === 0) {
            return
        }

        mutator.performAsUndoGroup(async () => {
            if (draggedNeedsUpdate) {
                await mutator.changePropertyValue(
                    board.id,
                    dragged,
                    dateDisplayProperty.id,
                    JSON.stringify(draggedNewProp),
                )
            }
            for (const upd of cascadeUpdates) {
                await mutator.changePropertyValue(
                    board.id,
                    upd.card,
                    dateDisplayProperty.id,
                    JSON.stringify(upd.value),
                )
            }
        })
    }

    // Document-level release listener — flushes any pending drag-change
    // exactly once when the user releases the input. Listens to mouse,
    // pointer, and touch end events so the commit fires whether the user
    // dragged with a mouse, touch, or stylus, and so a stuck drag can be
    // recovered when a pointercancel arrives. The pendingDragRef is nulled
    // immediately so later events in the same release sequence become
    // no-ops, even if multiple end-of-drag events fire back to back.
    useEffect(() => {
        const flush = () => {
            const pending = pendingDragRef.current
            if (!pending) {
                return
            }
            pendingDragRef.current = null
            commitDragChangeRef.current(pending.taskId, pending.start, pending.end)
        }
        document.addEventListener('mouseup', flush)
        document.addEventListener('pointerup', flush)
        document.addEventListener('pointercancel', flush)
        document.addEventListener('touchend', flush)
        document.addEventListener('touchcancel', flush)
        return () => {
            document.removeEventListener('mouseup', flush)
            document.removeEventListener('pointerup', flush)
            document.removeEventListener('pointercancel', flush)
            document.removeEventListener('touchend', flush)
            document.removeEventListener('touchcancel', flush)
        }
    }, [])

    if (!dateDisplayProperty) {
        return (
            <div className='GanttContainer GanttContainer--empty'>
                {intl.formatMessage({
                    id: 'GanttView.no-date-property',
                    defaultMessage: 'Pick a date property in "Display by" to render the timeline.',
                })}
            </div>
        )
    }

    if (ganttTasks.length === 0) {
        return (
            <div className='GanttContainer GanttContainer--empty'>
                {intl.formatMessage({
                    id: 'GanttView.no-cards',
                    defaultMessage: 'No cards have a value for this date property yet.',
                })}
            </div>
        )
    }

    const cardsById = new Map<string, Card>(cards.map((c) => [c.id, c]))

    // Header click sorts the rows by that column (again: reverse). Saved to
    // the view when the user may edit it, else kept for this session.
    const onHeaderClick = (e: React.MouseEvent, columnId: string) => {
        if (resizingRef.current || (e.target as Element).closest('.GanttContainer__props-grip')) {
            return
        }
        const next = nextGanttSort(currentSort, columnId)
        if (canSaveViewSettings) {
            mutator.changeViewSortOptions(activeView.boardId, activeView.id, activeView.fields.sortOptions, [next])
        } else {
            setLocalSort(next)
        }
    }

    // A click on empty space in a panel row (anywhere on a read-only
    // panel) brings that row's bar into view.
    const onPanelRowClick = (e: React.MouseEvent<HTMLDivElement>, cardId: string) => {
        const target = e.target as HTMLElement
        const onEmptySpace = target === e.currentTarget ||
            target.classList.contains('GanttContainer__props-cell') ||
            Boolean(target.closest('.GanttContainer__props-aggregate'))
        if (canEditCells && !onEmptySpace) {
            return
        }
        const gantt = ganttRef.current
        const bar = gantt?.get_bar(cardId)
        if (gantt && bar) {
            gantt.$container.scrollTo({left: Math.max(0, Number(bar.$bar.getAttribute('x')) - 40), behavior: 'smooth'})
        }
    }

    const aggregateText = (a: PanelAggregate): string => {
        if (a.kind === 'sum') {
            return `Σ ${a.value.toLocaleString(undefined, {maximumFractionDigits: 2})}`
        }
        const from = new Date(a.start).toLocaleDateString()
        const to = new Date(a.end).toLocaleDateString()
        return from === to ? from : `${from} → ${to}`
    }
    const aggregateTitle = (a: PanelAggregate): string => (a.kind === 'sum' ?
        intl.formatMessage({id: 'GanttView.sum-of-milestones', defaultMessage: 'Σ of {count} milestones'}, {count: a.count}) :
        intl.formatMessage({id: 'GanttView.range-of-milestones', defaultMessage: 'Range of {count} milestones'}, {count: a.count}))

    const nameLabel = intl.formatMessage({id: 'TableComponent.name', defaultMessage: 'Name'})
    const columns: Array<{id: string, label: string}> = [
        ...(titleColumnVisible ? [{id: Constants.titleColumnId, label: nameLabel}] : []),
        ...sidePropertyTemplates.map((p) => ({id: p.id, label: p.name})),
    ]

    return (
        <div className='GanttContainer'>
            <div className='GanttContainer__layout'>
                {showSidePanel && (
                    <div className='GanttContainer__props'>
                        <div
                            className='GanttContainer__props-header'
                            style={{height: FRAPPE_HEADER_HEIGHT}}
                        >
                            {columns.map((col) => {
                                const sorted = currentSort?.propertyId === col.id
                                return (
                                    <div
                                        key={col.id}
                                        className={'GanttContainer__props-cell GanttContainer__props-cell--header' + (sorted ? ' GanttContainer__props-cell--sorted' : '')}
                                        style={{width: getEffectiveColumnWidth(col.id)}}
                                        title={col.label}
                                        onClick={(e) => onHeaderClick(e, col.id)}
                                    >
                                        <span className='GanttContainer__props-cell-text'>{col.label}</span>
                                        {sorted && (currentSort?.reversed ? <SortDownIcon/> : <SortUpIcon/>)}
                                        <div
                                            className='GanttContainer__props-grip'
                                            onPointerDown={(e) => startColumnResize(e, col.id)}
                                            role='separator'
                                            aria-label={intl.formatMessage({id: 'GanttView.resize-column', defaultMessage: 'Resize column'})}
                                        />
                                    </div>
                                )
                            })}
                        </div>
                        <div
                            className='GanttContainer__props-body'
                            onMouseOver={(e) => {
                                const row = (e.target as Element).closest('[data-row-index]')
                                setHoverRow(row ? Number(row.getAttribute('data-row-index')) : -1)
                            }}
                            onMouseLeave={() => setHoverRow(-1)}
                        >
                            <div
                                ref={sidePanelInnerRef}
                                className='GanttContainer__props-body-inner'
                            >
                                {ganttTasks.map((t, index) => {
                                    const card = cardsById.get(t.id)
                                    if (!card) {
                                        return null
                                    }
                                    const fullTitle = `${card.fields?.icon ? card.fields.icon + ' ' : ''}${card.title || untitledLabel}`
                                    const aggregates = panelAggregates.get(card.id)
                                    return (
                                        <div
                                            key={t.id}
                                            className='GanttContainer__props-row'
                                            data-row-index={index}
                                            style={{height: ROW_HEIGHT}}
                                            onClick={(e) => onPanelRowClick(e, t.id)}
                                        >
                                            {titleColumnVisible && (
                                                <div
                                                    className='GanttContainer__props-cell'
                                                    style={{width: getEffectiveColumnWidth(Constants.titleColumnId)}}
                                                >
                                                    <span
                                                        className='GanttContainer__props-name'
                                                        role='button'
                                                        tabIndex={0}
                                                        title={fullTitle}
                                                        onClick={(e) => {
                                                            e.stopPropagation()
                                                            showCard(card.id)
                                                        }}
                                                        onKeyDown={(e) => {
                                                            if (e.key === 'Enter') {
                                                                showCard(card.id)
                                                            }
                                                        }}
                                                    >
                                                        {fullTitle}
                                                    </span>
                                                </div>
                                            )}
                                            {sidePropertyTemplates.map((p) => {
                                                const aggregate = aggregates?.get(p.id)
                                                return (
                                                    <div
                                                        key={p.id}
                                                        className='GanttContainer__props-cell'
                                                        style={{width: getEffectiveColumnWidth(p.id)}}
                                                    >
                                                        {aggregate ? (
                                                            <span
                                                                className='GanttContainer__props-aggregate'
                                                                title={aggregateTitle(aggregate)}
                                                            >
                                                                {aggregateText(aggregate)}
                                                            </span>
                                                        ) : (
                                                            <PropertyValueElement
                                                                board={board}
                                                                card={card}
                                                                propertyTemplate={p}
                                                                readOnly={!canEditCells}
                                                                showEmptyPlaceholder={false}
                                                            />
                                                        )}
                                                    </div>
                                                )
                                            })}
                                        </div>
                                    )
                                })}
                            </div>
                        </div>
                    </div>
                )}
                <div className='GanttContainer__chart-wrap'>
                    <div
                        ref={containerRef}
                        className='GanttContainer__chart'
                    />
                    {/* Minimap is a sibling of the chart container, not a
                        child — frappe-gantt's `el.innerHTML = ''` rebuild
                        path would otherwise wipe React's DOM nodes. */}
                    <GanttMiniMap
                        containerRef={containerRef}
                        version={structuralSignature}
                    />
                </div>
            </div>
        </div>
    )
}

// Synthetic task handed to frappe's popup when a milestone diamond is
// hovered — the diamond isn't a frappe task, but sharing the popup keeps
// its positioning and styling.
type MilestonePopupTask = GanttTask & {milestoneOf: string}

function isMilestonePopupTask(task: GanttTask): task is MilestonePopupTask {
    return typeof (task as Partial<MilestonePopupTask>).milestoneOf === 'string'
}

// What the incremental path compares to decide whether a bar needs a refresh.
function taskSyncKey(t: GanttTask): string {
    return `${t.start}|${t.end}|${t.name}|${t.progress ?? ''}|${t.custom_class || ''}`
}

// Popup helpers; callers pass already-escaped HTML.
function popupRowHtml(labelHtml: string, valueHtml: string): string {
    return (
        `<div class="GanttPopup__row">` +
        `<span class="GanttPopup__label">${labelHtml}</span>` +
        `<span class="GanttPopup__value">${valueHtml}</span>` +
        `</div>`
    )
}

function cardTitleHtml(card: Card, untitled: string): string {
    return `${card.fields?.icon ? escapeHtml(card.fields.icon) + ' ' : ''}${escapeHtml(card.title || untitled)}`
}

// escapeHtml mirrors the tiny helper Calendar uses inline — popups receive
// raw card titles, which can contain `<` etc.
function escapeHtml(s: string): string {
    return s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

export default GanttView
