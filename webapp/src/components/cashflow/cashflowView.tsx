// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// Cashflow view — money planning matrix. Rows are groups of cards (by the
// "Rows by" property, e.g. the contract a payment stage links to),
// columns are months, a cell is the sum of the "Amount" property of the
// cards dated in that month (per currency when "Currency" is set) with a
// thin bar showing the share of each "Color by" option (e.g. Plan /
// Invoiced / Paid). Hover or click a cell to list its cards; click a card
// to open it.
//
// All grouping / bucketing / totals live in cashflowModel.ts (unit
// tested); this component only resolves the view's properties, keeps the
// month range and renders.
//
// Month range: start month + number of months, moved with the toolbar
// (prev / Today / next, month count, Fit). It is saved to the view
// (debounced) when the user may edit the view; otherwise — read-only
// boards, shared links — it only lives in this component's state.

import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {FormattedMessage, useIntl} from 'react-intl'

import {Board, IPropertyTemplate} from '../../blocks/board'
import {BoardView} from '../../blocks/boardView'
import {Card} from '../../blocks/card'
import {ClientConfig} from '../../config/clientConfig'
import {Permission} from '../../constants'
import {useHasCurrentBoardPermissions} from '../../hooks/permissions'
import mutator from '../../mutator'
import {getCurrentBoardCards} from '../../store/cards'
import {getClientConfig} from '../../store/clientConfig'
import {useAppSelector} from '../../store/hooks'
import {getBoardUsers} from '../../store/users'
import {IUser} from '../../user'
import {Utils} from '../../utils'
import Button from '../../widgets/buttons/button'
import IconButton from '../../widgets/buttons/iconButton'
import CheckIcon from '../../widgets/icons/check'
import CompassIcon from '../../widgets/icons/compassIcon'
import Menu from '../../widgets/menu'
import MenuWrapper from '../../widgets/menuWrapper'
import RootPortal from '../rootPortal'

import {
    CASHFLOW_ALL_KEY,
    CASHFLOW_MONTH_COUNT_CHOICES,
    CASHFLOW_NONE_KEY,
    CashflowCell,
    CashflowEntry,
    CashflowLabelContext,
    buildCashflowEntries,
    buildCashflowMatrix,
    cashflowOptionLabel,
    cashflowRowLabel,
    dateOfMonthIndex,
    fitCashflowRange,
    formatCashflowAmount,
    formatMonthKey,
    isCashflowAmountPropertyType,
    isCashflowColorPropertyType,
    isCashflowCurrencyPropertyType,
    isCashflowRowPropertyType,
    monthIndexOfDate,
    resolveCashflowDateProperty,
    resolveCashflowRange,
} from './cashflowModel'

import './cashflowView.scss'

type Props = {
    board: Board
    cards: Card[]
    activeView: BoardView
    readonly: boolean
    showCard: (cardId?: string) => void
}

type RangeFields = {startMonth?: string, monthCount?: number}

type PopoverState = {
    key: string
    title: string
    cell: CashflowCell
    anchor: {left: number, top: number, bottom: number}
    pinned: boolean
    // Opened from the keyboard: move focus into the list.
    focus?: boolean
}

const SAVE_DELAY_MS = 500
const HIDE_DELAY_MS = 150
const POPOVER_WIDTH = 340

const sameRange = (a: RangeFields, b: RangeFields): boolean => a.startMonth === b.startMonth && a.monthCount === b.monthCount

function pickProperty(properties: readonly IPropertyTemplate[], id: string | undefined, accepts: (t: IPropertyTemplate['type']) => boolean): IPropertyTemplate | undefined {
    const p = id ? properties.find((o) => o.id === id) : undefined
    return p && accepts(p.type) ? p : undefined
}

const CashflowView = (props: Props): JSX.Element => {
    const {board, cards, activeView, readonly, showCard} = props
    const intl = useIntl()
    const fields = activeView.fields
    const properties = board.cardProperties || []

    // Same rule as the Timeline view: saving view settings needs the
    // permission the server checks when patching the view block.
    const canManageCards = useHasCurrentBoardPermissions([Permission.ManageBoardCards])
    const canSaveViewSettings = !readonly && canManageCards

    const boardUsers = useAppSelector<{[key: string]: IUser}>(getBoardUsers)
    const clientConfig = useAppSelector<ClientConfig>(getClientConfig)
    // All cards of the board (not just the filtered ones) so a payment's
    // contract still resolves to its title when the filter hides contracts.
    const boardCards = useAppSelector<Card[]>(getCurrentBoardCards)

    // ---- properties ------------------------------------------------------

    const dateProperty = useMemo(() => resolveCashflowDateProperty(properties, fields.dateDisplayPropertyId), [properties, fields.dateDisplayPropertyId])
    const amountProperty = useMemo(() => pickProperty(properties, fields.cashflowAmountPropertyId, isCashflowAmountPropertyType), [properties, fields.cashflowAmountPropertyId])
    const rowProperty = useMemo(() => pickProperty(properties, fields.cashflowRowPropertyId, isCashflowRowPropertyType), [properties, fields.cashflowRowPropertyId])
    const currencyProperty = useMemo(() => pickProperty(properties, fields.cashflowCurrencyPropertyId, isCashflowCurrencyPropertyType), [properties, fields.cashflowCurrencyPropertyId])
    const colorProperty = useMemo(() => pickProperty(properties, fields.colorPropertyId, isCashflowColorPropertyType), [properties, fields.colorPropertyId])

    const {entries, skippedCount} = useMemo(
        () => buildCashflowEntries(cards, {dateProperty, amountProperty, rowProperty, currencyProperty, colorProperty}),
        [cards, dateProperty, amountProperty, rowProperty, currencyProperty, colorProperty],
    )

    // ---- month range -----------------------------------------------------

    const savedRange: RangeFields = {startMonth: fields.cashflowStartMonth, monthCount: fields.cashflowMonthCount}
    const [localRange, setLocalRange] = useState<{viewId: string, range: RangeFields} | null>(null)
    const pendingSaveRef = useRef<{timer: number, old: RangeFields, run: () => void} | null>(null)

    const flushPendingSave = useCallback(() => {
        const pending = pendingSaveRef.current
        if (pending) {
            window.clearTimeout(pending.timer)
            pendingSaveRef.current = null
            pending.run()
        }
    }, [])

    // Save a pending change before switching to another view or unmounting.
    useEffect(() => flushPendingSave, [activeView.id, flushPendingSave])

    // When the saved range changes and nothing of ours is pending (our save
    // landed, an undo, another editor), show the saved range again.
    useEffect(() => {
        if (canSaveViewSettings && !pendingSaveRef.current) {
            setLocalRange(null)
        }
    }, [fields.cashflowStartMonth, fields.cashflowMonthCount])

    const rangeFields = localRange && localRange.viewId === activeView.id ? localRange.range : savedRange
    const currentMonth = monthIndexOfDate(new Date())
    const {startMonth, monthCount} = resolveCashflowRange(rangeFields.startMonth, rangeFields.monthCount, currentMonth)

    const applyRange = (next: RangeFields) => {
        setLocalRange({viewId: activeView.id, range: next})
        if (!canSaveViewSettings) {
            return
        }
        const previous = pendingSaveRef.current
        if (previous) {
            window.clearTimeout(previous.timer)
        }
        const old = previous ? previous.old : savedRange
        const {boardId, id: viewId} = activeView
        const run = () => {
            if (!sameRange(old, next)) {
                mutator.changeViewCashflowRange(boardId, viewId, old, next)
            }
        }
        pendingSaveRef.current = {
            old,
            run,
            timer: window.setTimeout(() => {
                pendingSaveRef.current = null
                run()
            }, SAVE_DELAY_MS),
        }
    }

    const fitRange = useMemo(() => fitCashflowRange(entries), [entries])
    const shiftRange = (delta: number) => applyRange({startMonth: formatMonthKey(startMonth + delta), monthCount: rangeFields.monthCount})
    // "Today" clears the start month so the range keeps following today.
    const goToToday = () => applyRange({monthCount: rangeFields.monthCount})
    const setMonthCount = (count: number) => applyRange({startMonth: rangeFields.startMonth, monthCount: count})
    const fitToData = () => {
        if (fitRange) {
            applyRange({startMonth: formatMonthKey(fitRange.startMonth), monthCount: fitRange.monthCount})
        }
    }

    // ---- labels ----------------------------------------------------------

    const untitledLabel = intl.formatMessage({id: 'CashflowView.untitled', defaultMessage: 'Untitled'})
    const labelContext = useMemo<CashflowLabelContext>(() => {
        const titles = new Map<string, string>()
        for (const c of boardCards) {
            titles.set(c.id, c.title)
        }
        return {
            cardTitle: (id) => titles.get(id),
            userName: (id) => {
                const user = boardUsers[id]
                return user ? Utils.getUserDisplayName(user, clientConfig.teammateNameDisplay) : undefined
            },
            noneLabel: intl.formatMessage({id: 'CashflowView.no-value', defaultMessage: 'No {property}'}, {property: rowProperty?.name || ''}),
            allLabel: intl.formatMessage({id: 'CashflowView.all-cards', defaultMessage: 'All cards'}),
            untitledLabel,
        }
    }, [boardCards, boardUsers, clientConfig.teammateNameDisplay, rowProperty, intl, untitledLabel])

    const currencyOrder = useMemo(() => (currencyProperty?.options || []).map((o) => o.id), [currencyProperty])
    const colorOrder = useMemo(() => (colorProperty?.options || []).map((o) => o.id), [colorProperty])

    const matrix = useMemo(() => buildCashflowMatrix(entries, {
        startMonth,
        monthCount,
        rowLabel: (key) => cashflowRowLabel(key, rowProperty, labelContext),
        currencyOrder,
        colorOrder,
    }), [entries, startMonth, monthCount, rowProperty, labelContext, currencyOrder, colorOrder])

    const currencyLabel = (key: string): string => {
        if (key === CASHFLOW_ALL_KEY) {
            return ''
        }
        if (key === CASHFLOW_NONE_KEY) {
            return intl.formatMessage({id: 'CashflowView.no-currency', defaultMessage: 'no currency'})
        }
        return cashflowOptionLabel(currencyProperty, key)
    }

    const colorClass = (key: string): string => {
        const option = (colorProperty?.options || []).find((o) => o.id === key)
        return option?.color ? `CashflowColor--${option.color}` : 'CashflowColor--none'
    }

    const colorLabel = (key: string): string => {
        if (!colorProperty) {
            return ''
        }
        if (key === CASHFLOW_NONE_KEY) {
            return intl.formatMessage({id: 'CashflowView.no-value', defaultMessage: 'No {property}'}, {property: colorProperty.name})
        }
        return cashflowOptionLabel(colorProperty, key)
    }

    const monthShort = (m: number) => intl.formatDate(dateOfMonthIndex(m), {month: 'short'})
    const monthYear = (m: number) => intl.formatDate(dateOfMonthIndex(m), {year: 'numeric'})
    const monthLong = (m: number) => intl.formatDate(dateOfMonthIndex(m), {month: 'long', year: 'numeric'})
    const monthShortYear = (m: number) => intl.formatDate(dateOfMonthIndex(m), {month: 'short', year: 'numeric'})

    // Date-only values are 12:00 UTC of the picked day: format them in UTC
    // so the day never shifts with the viewer's time zone.
    const formatEntryDate = (e: CashflowEntry): string => {
        const fmt = (ms: number) => intl.formatDate(ms, {day: 'numeric', month: 'short', year: 'numeric', timeZone: e.date.includeTime ? undefined : 'UTC'})
        if (e.date.fromMs !== undefined && e.date.toMs !== undefined && e.date.fromMs !== e.date.toMs) {
            return `${fmt(e.date.fromMs)} → ${fmt(e.date.toMs)}`
        }
        return fmt(e.date.ms)
    }

    const totalLabel = intl.formatMessage({id: 'CashflowView.total', defaultMessage: 'Total'})

    // ---- popover ---------------------------------------------------------

    const [popover, setPopover] = useState<PopoverState | null>(null)
    const hideTimerRef = useRef<number | undefined>(undefined)
    const popoverRef = useRef<HTMLDivElement | null>(null)

    const cancelHide = () => {
        if (hideTimerRef.current !== undefined) {
            window.clearTimeout(hideTimerRef.current)
            hideTimerRef.current = undefined
        }
    }
    const scheduleHide = () => {
        cancelHide()
        hideTimerRef.current = window.setTimeout(() => {
            hideTimerRef.current = undefined
            setPopover((p) => (p && p.pinned ? p : null))
        }, HIDE_DELAY_MS)
    }
    useEffect(() => cancelHide, [])

    // A pinned popover closes on Escape or a click outside it.
    useEffect(() => {
        if (!popover?.pinned) {
            return undefined
        }
        const onDown = (e: MouseEvent) => {
            const target = e.target as Node | null
            if (target && popoverRef.current?.contains(target)) {
                return
            }
            if (target instanceof Element && target.closest('.CashflowTable__cell--interactive')) {
                return
            }
            setPopover(null)
        }
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setPopover(null)
            }
        }
        document.addEventListener('mousedown', onDown)
        document.addEventListener('keydown', onKey)
        return () => {
            document.removeEventListener('mousedown', onDown)
            document.removeEventListener('keydown', onKey)
        }
    }, [popover?.pinned])

    // The popover is positioned from the cell's screen rect; any change of
    // what is shown makes it stale.
    useEffect(() => {
        setPopover(null)
    }, [matrix])

    const anchorOf = (el: Element) => {
        const r = el.getBoundingClientRect()
        return {left: r.left, top: r.top, bottom: r.bottom}
    }

    const cellProps = (key: string, title: string, cell: CashflowCell | undefined, className: string): React.TdHTMLAttributes<HTMLTableCellElement> => {
        if (!cell || cell.entries.length === 0) {
            return {className}
        }
        const open = (el: Element, focus: boolean) => setPopover({key, title, cell, anchor: anchorOf(el), pinned: true, focus})
        return {
            className: `${className} CashflowTable__cell--interactive${popover?.key === key ? ' CashflowTable__cell--active' : ''}`,
            tabIndex: 0,
            role: 'button',
            'aria-haspopup': 'dialog',
            'aria-label': title,
            onMouseEnter: (e) => {
                cancelHide()
                const el = e.currentTarget
                setPopover((p) => (p && p.pinned ? p : {key, title, cell, anchor: anchorOf(el), pinned: false}))
            },
            onMouseLeave: scheduleHide,
            onClick: (e) => {
                e.stopPropagation()
                if (popover?.key === key && popover.pinned) {
                    setPopover(null)
                } else {
                    open(e.currentTarget, false)
                }
            },
            onKeyDown: (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    open(e.currentTarget, true)
                }
            },
        }
    }

    useEffect(() => {
        if (popover?.focus) {
            popoverRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
        }
    }, [popover])

    const openCard = (cardId: string) => {
        setPopover(null)
        showCard(cardId)
    }

    // ---- rendering helpers ------------------------------------------------

    const showCurrency = Boolean(currencyProperty)

    const renderTotals = (cell: CashflowCell | undefined, compact = true) => {
        if (!cell || cell.entries.length === 0) {
            return null
        }
        return cell.totals.map((t) => (
            <div
                key={t.currencyKey}
                className='CashflowCell__line'
            >
                <div className='CashflowCell__amount'>
                    <span className='CashflowCell__value'>{formatCashflowAmount(t.amount, intl.locale, compact)}</span>
                    {showCurrency && <span className='CashflowCell__currency'>{currencyLabel(t.currencyKey)}</span>}
                </div>
                {colorProperty && t.shares.length > 0 &&
                    <div className='CashflowBar'>
                        {t.shares.map((s) => (
                            <span
                                key={s.colorKey}
                                className={`CashflowBar__seg ${colorClass(s.colorKey)}`}
                                style={{flexGrow: s.fraction}}
                            />
                        ))}
                    </div>
                }
            </div>
        ))
    }

    // One currency's slice of a totals cell (totals rows are per currency).
    const currencySlice = (cell: CashflowCell | undefined, currencyKey: string): CashflowCell | undefined => {
        if (!cell) {
            return undefined
        }
        const totals = cell.totals.filter((t) => t.currencyKey === currencyKey)
        if (totals.length === 0) {
            return undefined
        }
        return {totals, entries: cell.entries.filter((e) => e.currencyKey === currencyKey)}
    }

    const rowIsCard = rowProperty?.type === 'task' || rowProperty?.type === 'multiTask'
    const boardCardIds = useMemo(() => new Set(boardCards.map((c) => c.id)), [boardCards])

    // ---- render ----------------------------------------------------------

    if (!dateProperty || !amountProperty) {
        return (
            <div className='CashflowContainer'>
                <div className='CashflowContainer__empty'>
                    {!dateProperty ?
                        <FormattedMessage
                            id='CashflowView.no-date-property'
                            defaultMessage='Pick a date or deadline property in "Date by" to see the cashflow.'
                        /> :
                        <FormattedMessage
                            id='CashflowView.no-amount-property'
                            defaultMessage='Pick a number property in "Amount" to see the cashflow.'
                        />}
                </div>
            </div>
        )
    }

    const endMonth = startMonth + monthCount - 1
    const monthCountChoices = Array.from(new Set([...CASHFLOW_MONTH_COUNT_CHOICES, monthCount])).sort((a, b) => a - b)

    const toolbar = (
        <div className='CashflowToolbar'>
            <IconButton
                className='CashflowToolbar__arrow'
                title={intl.formatMessage({id: 'CashflowView.previous-month', defaultMessage: 'Previous month'})}
                icon={<CompassIcon icon='chevron-left'/>}
                onClick={() => shiftRange(-1)}
            />
            <Button
                onClick={goToToday}
                active={rangeFields.startMonth === undefined}
            >
                <FormattedMessage
                    id='CashflowView.today'
                    defaultMessage='Today'
                />
            </Button>
            <IconButton
                className='CashflowToolbar__arrow'
                title={intl.formatMessage({id: 'CashflowView.next-month', defaultMessage: 'Next month'})}
                icon={<CompassIcon icon='chevron-right'/>}
                onClick={() => shiftRange(1)}
            />
            <span className='CashflowToolbar__range'>
                {monthShortYear(startMonth)}{' – '}{monthShortYear(endMonth)}
            </span>
            <MenuWrapper label={intl.formatMessage({id: 'CashflowView.months-menu', defaultMessage: 'Number of months'})}>
                <Button>
                    <FormattedMessage
                        id='CashflowView.month-count'
                        defaultMessage='{count, plural, one {# month} other {# months}}'
                        values={{count: monthCount}}
                    />
                </Button>
                <Menu>
                    {monthCountChoices.map((n) => (
                        <Menu.Text
                            key={n}
                            id={String(n)}
                            name={intl.formatMessage({id: 'CashflowView.month-count', defaultMessage: '{count, plural, one {# month} other {# months}}'}, {count: n})}
                            rightIcon={n === monthCount ? <CheckIcon/> : undefined}
                            onClick={() => setMonthCount(n)}
                        />
                    ))}
                </Menu>
            </MenuWrapper>
            <Button
                onClick={fitToData}
                disabled={!fitRange}
                title={intl.formatMessage({id: 'CashflowView.fit-hint', defaultMessage: 'Show every month that has amounts'})}
            >
                <FormattedMessage
                    id='CashflowView.fit'
                    defaultMessage='Fit'
                />
            </Button>
            <div className='octo-spacer'/>
            {skippedCount > 0 &&
                <span className='CashflowToolbar__note'>
                    <FormattedMessage
                        id='CashflowView.skipped'
                        defaultMessage='{count, plural, one {# card without date or amount} other {# cards without date or amount}}'
                        values={{count: skippedCount}}
                    />
                </span>
            }
        </div>
    )

    const monthClass = (m: number, base: string) => (m === currentMonth ? `${base} CashflowTable--today` : base)

    let body: React.ReactNode
    if (matrix.rows.length === 0) {
        body = (
            <div className='CashflowContainer__empty'>
                {entries.length === 0 ?
                    <FormattedMessage
                        id='CashflowView.no-entries'
                        defaultMessage='No cards have both a date and an amount yet.'
                    /> :
                    <FormattedMessage
                        id='CashflowView.no-entries-in-range'
                        defaultMessage='No amounts in these months. Use "Fit" to show every month that has amounts.'
                    />}
            </div>
        )
    } else {
        const totalsRows = matrix.currencyKeys.length > 0 ? matrix.currencyKeys : [CASHFLOW_ALL_KEY]
        body = (
            <div
                className='CashflowScroll'
                onScroll={() => setPopover(null)}
            >
                <table className='CashflowTable'>
                    <thead>
                        <tr>
                            <th className='CashflowTable__corner'>
                                {rowProperty?.name || ''}
                            </th>
                            {matrix.months.map((m) => (
                                <th
                                    key={m}
                                    className={monthClass(m, 'CashflowTable__month')}
                                    title={monthLong(m)}
                                >
                                    <div className='CashflowTable__monthName'>{monthShort(m)}</div>
                                    <div className='CashflowTable__monthYear'>{monthYear(m)}</div>
                                </th>
                            ))}
                            <th className='CashflowTable__month CashflowTable__totalCol'>
                                {totalLabel}
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {matrix.rows.map((row) => (
                            <tr key={row.key}>
                                <th
                                    scope='row'
                                    className='CashflowTable__label'
                                    title={row.label}
                                >
                                    {rowIsCard && boardCardIds.has(row.key) ?
                                        <button
                                            type='button'
                                            className='CashflowTable__labelLink'
                                            onClick={() => openCard(row.key)}
                                        >
                                            {row.label}
                                        </button> :
                                        <span className='CashflowTable__labelText'>{row.label}</span>}
                                </th>
                                {matrix.months.map((m) => (
                                    <td
                                        key={m}
                                        {...cellProps(`${row.key}|${m}`, `${row.label} · ${monthLong(m)}`, row.cells.get(m), monthClass(m, 'CashflowTable__cell'))}
                                    >
                                        {renderTotals(row.cells.get(m))}
                                    </td>
                                ))}
                                <td {...cellProps(`${row.key}|total`, `${row.label} · ${totalLabel}`, row.total, 'CashflowTable__cell CashflowTable__totalCol')}>
                                    {renderTotals(row.total)}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                    <tfoot>
                        {totalsRows.map((currencyKey) => {
                            const label = showCurrency ? `${totalLabel} ${currencyLabel(currencyKey)}` : totalLabel
                            const sliceOf = (cell: CashflowCell | undefined) => (showCurrency ? currencySlice(cell, currencyKey) : cell)
                            const grand = sliceOf(matrix.grandTotal)
                            return (
                                <tr
                                    key={currencyKey}
                                    className='CashflowTable__totalsRow'
                                >
                                    <th
                                        scope='row'
                                        className='CashflowTable__label'
                                    >
                                        <span className='CashflowTable__labelText'>{label}</span>
                                    </th>
                                    {matrix.months.map((m) => {
                                        const cell = sliceOf(matrix.totalsByMonth.get(m))
                                        return (
                                            <td
                                                key={m}
                                                {...cellProps(`__total|${currencyKey}|${m}`, `${label} · ${monthLong(m)}`, cell, monthClass(m, 'CashflowTable__cell'))}
                                            >
                                                {renderTotals(cell)}
                                            </td>
                                        )
                                    })}
                                    <td {...cellProps(`__total|${currencyKey}|total`, label, grand, 'CashflowTable__cell CashflowTable__totalCol')}>
                                        {renderTotals(grand)}
                                    </td>
                                </tr>
                            )
                        })}
                    </tfoot>
                </table>
            </div>
        )
    }

    let popoverElement: React.ReactNode = null
    if (popover) {
        const {anchor} = popover
        const viewportWidth = window.innerWidth
        const viewportHeight = window.innerHeight
        const left = Math.max(8, Math.min(anchor.left, viewportWidth - POPOVER_WIDTH - 8))
        const spaceBelow = viewportHeight - anchor.bottom
        const below = spaceBelow >= 240 || spaceBelow >= anchor.top
        const style: React.CSSProperties = below ?
            {left, top: anchor.bottom + 4, maxHeight: Math.max(120, spaceBelow - 12)} :
            {left, bottom: (viewportHeight - anchor.top) + 4, maxHeight: Math.max(120, anchor.top - 12)}
        popoverElement = (
            <RootPortal>
                <div
                    ref={popoverRef}
                    className='CashflowPopover'
                    style={style}
                    role='dialog'
                    aria-label={popover.title}
                    onMouseEnter={cancelHide}
                    onMouseLeave={() => {
                        if (!popover.pinned) {
                            scheduleHide()
                        }
                    }}
                >
                    <div className='CashflowPopover__title'>{popover.title}</div>
                    <div className='CashflowPopover__totals'>
                        {popover.cell.totals.map((t) => (
                            <span
                                key={t.currencyKey}
                                className='CashflowPopover__total'
                            >
                                {formatCashflowAmount(t.amount, intl.locale, false)}
                                {showCurrency ? ` ${currencyLabel(t.currencyKey)}` : ''}
                            </span>
                        ))}
                    </div>
                    <ul className='CashflowPopover__list'>
                        {popover.cell.entries.map((e) => {
                            const option = colorLabel(e.colorKey)
                            return (
                                <li key={e.cardId}>
                                    <button
                                        type='button'
                                        className='CashflowPopover__card'
                                        onClick={() => openCard(e.cardId)}
                                    >
                                        {colorProperty && <span className={`CashflowPopover__swatch ${colorClass(e.colorKey)}`}/>}
                                        <span className='CashflowPopover__cardTitle'>{e.title || untitledLabel}</span>
                                        <span className='CashflowPopover__amount'>
                                            {formatCashflowAmount(e.amount, intl.locale, false)}
                                            {showCurrency ? ` ${currencyLabel(e.currencyKey)}` : ''}
                                        </span>
                                        <span className='CashflowPopover__meta'>
                                            {formatEntryDate(e)}
                                            {option ? ` · ${option}` : ''}
                                        </span>
                                    </button>
                                </li>
                            )
                        })}
                    </ul>
                </div>
            </RootPortal>
        )
    }

    return (
        <div className='CashflowContainer'>
            {toolbar}
            {body}
            {popoverElement}
        </div>
    )
}

export default React.memo(CashflowView)
