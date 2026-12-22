// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// Pure aggregation for the Cashflow view: turns the view's cards into a
// rows × months money matrix. No React, no store — everything the view
// needs (labels, option order, "today") is passed in, so the rules below
// are unit-tested in cashflowModel.test.ts.
//
// Rules:
//  - A card contributes when it has both a date (the Date by property:
//    the range's `to` when set, else `from`) and a numeric amount. Other
//    cards are counted in `skippedCount`.
//  - Date-only values are stored as 12:00 UTC of the picked day, so their
//    month is read in UTC; values with `includeTime` are real instants and
//    are read in the viewer's local time.
//  - Rows by a multi-value property (multiSelect, multiPerson, multiTask)
//    use the FIRST stored value only, so a card is never counted twice.
//    An empty value goes to the "none" row, which always sorts last.
//  - Totals are kept per currency option and never summed across
//    currencies. Without a currency property every card shares one
//    synthetic currency.
//  - Colour shares use absolute amounts, so a refund (negative amount)
//    still takes its share of the bar instead of shrinking it.

import {IPropertyTemplate, PropertyTypeEnum} from '../../blocks/board'
import {Card} from '../../blocks/card'

// Row / currency / colour key for a card whose property is empty.
export const CASHFLOW_NONE_KEY = '__none'
// Row key when "Rows by" is None, and currency key when there is no
// currency property: one synthetic bucket holding every card.
export const CASHFLOW_ALL_KEY = '__all'

export const CASHFLOW_DEFAULT_MONTHS_BEFORE = 2
export const CASHFLOW_DEFAULT_MONTHS_AFTER = 12
export const CASHFLOW_DEFAULT_MONTH_COUNT = CASHFLOW_DEFAULT_MONTHS_BEFORE + 1 + CASHFLOW_DEFAULT_MONTHS_AFTER
export const CASHFLOW_MAX_MONTH_COUNT = 60
export const CASHFLOW_MONTH_COUNT_CHOICES = [3, 6, 12, 15, 18, 24, 36]

const ROW_PROPERTY_TYPES: readonly PropertyTypeEnum[] = [
    'select', 'multiSelect',
    'person', 'multiPerson', 'personNotify', 'multiPersonNotify',
    'task', 'multiTask',
]
const PERSON_TYPES: readonly PropertyTypeEnum[] = ['person', 'multiPerson', 'personNotify', 'multiPersonNotify']

export const isCashflowDatePropertyType = (t: PropertyTypeEnum): boolean => t === 'date' || t === 'deadline'
export const isCashflowAmountPropertyType = (t: PropertyTypeEnum): boolean => t === 'number'
export const isCashflowRowPropertyType = (t: PropertyTypeEnum): boolean => ROW_PROPERTY_TYPES.includes(t)
export const isCashflowCurrencyPropertyType = (t: PropertyTypeEnum): boolean => t === 'select'
export const isCashflowColorPropertyType = (t: PropertyTypeEnum): boolean => t === 'select'

// ---------------------------------------------------------------------------
// Months. A month is an integer index (year * 12 + zero-based month) so
// ranges are plain integer arithmetic; it is persisted as 'YYYY-MM'.

export function monthIndex(year: number, month0: number): number {
    return (year * 12) + month0
}

export function monthOfIndex(index: number): {year: number, month: number} {
    const year = Math.floor(index / 12)
    return {year, month: index - (year * 12)}
}

export function monthIndexOfDate(d: Date): number {
    return monthIndex(d.getFullYear(), d.getMonth())
}

export function formatMonthKey(index: number): string {
    const {year, month} = monthOfIndex(index)
    return `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}`
}

export function parseMonthKey(value: unknown): number | undefined {
    if (typeof value !== 'string') {
        return undefined
    }
    const m = /^(\d{4})-(\d{2})$/.exec(value)
    if (!m) {
        return undefined
    }
    const month = Number(m[2])
    if (month < 1 || month > 12) {
        return undefined
    }
    return monthIndex(Number(m[1]), month - 1)
}

// First day (local midnight) of a month index, for formatting headers.
export function dateOfMonthIndex(index: number): Date {
    const {year, month} = monthOfIndex(index)
    return new Date(year, month, 1)
}

// ---------------------------------------------------------------------------
// Property values

export type CashflowDate = {
    // The instant used for bucketing: the range's `to`, else `from`.
    ms: number
    fromMs?: number
    toMs?: number
    includeTime: boolean
}

export function readCashflowDate(raw: unknown): CashflowDate | undefined {
    if (typeof raw !== 'string' || raw === '') {
        return undefined
    }
    // Legacy single-timestamp values (same rule as createDatePropertyFromString).
    if (/^-?\d+$/.test(raw)) {
        const ms = Number(raw)
        return isFinite(ms) ? {ms, fromMs: ms, includeTime: false} : undefined
    }
    let parsed: unknown
    try {
        parsed = JSON.parse(raw)
    } catch {
        return undefined
    }
    if (!parsed || typeof parsed !== 'object') {
        return undefined
    }
    const obj = parsed as {from?: unknown, to?: unknown, includeTime?: unknown}
    const fromMs = typeof obj.from === 'number' && isFinite(obj.from) ? obj.from : undefined
    const toMs = typeof obj.to === 'number' && isFinite(obj.to) ? obj.to : undefined
    const ms = toMs ?? fromMs
    if (ms === undefined) {
        return undefined
    }
    return {ms, fromMs, toMs, includeTime: obj.includeTime === true}
}

export function monthIndexOfCashflowDate(date: CashflowDate): number {
    const d = new Date(date.ms)
    if (date.includeTime) {
        return monthIndex(d.getFullYear(), d.getMonth())
    }
    return monthIndex(d.getUTCFullYear(), d.getUTCMonth())
}

// Number properties are free text validated only with parseInt, so accept
// the usual human spellings: spaces / apostrophes as thousands separators,
// "1,234,567.89", and a lone decimal comma ("1500,50"). Anything else
// falls back to parseFloat, which is what the table's Sum calculation uses.
export function parseCashflowAmount(raw: unknown): number | undefined {
    const value = Array.isArray(raw) ? raw[0] : raw
    if (typeof value === 'number') {
        return isFinite(value) ? value : undefined
    }
    if (typeof value !== 'string') {
        return undefined
    }
    let s = value.replace(/[\s  _']/g, '')
    if (s === '') {
        return undefined
    }
    if (/^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) {
        s = s.replace(/,/g, '')
    } else if (/^[-+]?\d+,\d+$/.test(s)) {
        s = s.replace(',', '.')
    }
    let n = Number(s)
    if (!isFinite(n)) {
        n = parseFloat(s)
    }
    return isFinite(n) ? n : undefined
}

// The single value a card has for a property: the string itself, or the
// first non-empty entry of an array value ('' when unset).
export function firstPropertyValue(raw: unknown): string {
    if (typeof raw === 'string') {
        return raw
    }
    if (Array.isArray(raw)) {
        const first = raw.find((v) => typeof v === 'string' && v !== '')
        return typeof first === 'string' ? first : ''
    }
    return ''
}

// ---------------------------------------------------------------------------
// Entries

export type CashflowProperties = {
    dateProperty?: IPropertyTemplate
    amountProperty?: IPropertyTemplate
    rowProperty?: IPropertyTemplate
    currencyProperty?: IPropertyTemplate
    colorProperty?: IPropertyTemplate
}

export type CashflowEntry = {
    cardId: string
    title: string
    month: number
    date: CashflowDate
    amount: number
    rowKey: string
    currencyKey: string
    colorKey: string
}

export function buildCashflowEntries(cards: readonly Card[], props: CashflowProperties): {entries: CashflowEntry[], skippedCount: number} {
    const {dateProperty, amountProperty, rowProperty, currencyProperty, colorProperty} = props
    if (!dateProperty || !amountProperty) {
        return {entries: [], skippedCount: cards.length}
    }
    const entries: CashflowEntry[] = []
    let skippedCount = 0
    for (const card of cards) {
        const values = card.fields?.properties || {}
        const date = readCashflowDate(values[dateProperty.id])
        const amount = parseCashflowAmount(values[amountProperty.id])
        if (!date || amount === undefined) {
            skippedCount++
            continue
        }
        const keyOf = (p: IPropertyTemplate | undefined, unset: string): string => {
            if (!p) {
                return unset
            }
            return firstPropertyValue(values[p.id]) || CASHFLOW_NONE_KEY
        }
        entries.push({
            cardId: card.id,
            title: card.title || '',
            month: monthIndexOfCashflowDate(date),
            date,
            amount,
            rowKey: keyOf(rowProperty, CASHFLOW_ALL_KEY),
            currencyKey: keyOf(currencyProperty, CASHFLOW_ALL_KEY),
            colorKey: keyOf(colorProperty, CASHFLOW_NONE_KEY),
        })
    }
    return {entries, skippedCount}
}

// ---------------------------------------------------------------------------
// Matrix

export type CashflowShare = {
    colorKey: string
    amount: number
    fraction: number
}

export type CashflowCurrencyTotal = {
    currencyKey: string
    amount: number
    count: number
    shares: CashflowShare[]
}

export type CashflowCell = {
    // One total per currency present in the cell, in currency order.
    totals: CashflowCurrencyTotal[]
    // Cards of the cell, by date then title.
    entries: CashflowEntry[]
}

export type CashflowRow = {
    key: string
    label: string
    earliestMs: number
    cells: Map<number, CashflowCell>
    total: CashflowCell
}

export type CashflowMatrix = {
    months: number[]
    currencyKeys: string[]
    rows: CashflowRow[]
    totalsByMonth: Map<number, CashflowCell>
    grandTotal: CashflowCell
}

export type CashflowMatrixOptions = {
    startMonth: number
    monthCount: number
    rowLabel: (rowKey: string) => string
    // Option ids in display order; unknown keys follow alphabetically,
    // then the "none" key.
    currencyOrder?: readonly string[]
    colorOrder?: readonly string[]
}

export function orderCashflowKeys(keys: Iterable<string>, order: readonly string[] = []): string[] {
    const set = new Set(keys)
    const known = order.filter((k) => set.has(k))
    const knownSet = new Set(known)
    const unknown = [...set].filter((k) => !knownSet.has(k) && k !== CASHFLOW_NONE_KEY).sort()
    const tail = set.has(CASHFLOW_NONE_KEY) && !knownSet.has(CASHFLOW_NONE_KEY) ? [CASHFLOW_NONE_KEY] : []
    return [...known, ...unknown, ...tail]
}

function compareEntries(a: CashflowEntry, b: CashflowEntry): number {
    return (a.date.ms - b.date.ms) || a.title.localeCompare(b.title) || a.cardId.localeCompare(b.cardId)
}

export function summarizeCashflowCell(entries: readonly CashflowEntry[], currencyOrder: readonly string[] = [], colorOrder: readonly string[] = []): CashflowCell {
    const byCurrency = new Map<string, CashflowEntry[]>()
    for (const e of entries) {
        const list = byCurrency.get(e.currencyKey)
        if (list) {
            list.push(e)
        } else {
            byCurrency.set(e.currencyKey, [e])
        }
    }
    const totals = orderCashflowKeys(byCurrency.keys(), currencyOrder).map((currencyKey) => {
        const list = byCurrency.get(currencyKey) || []
        let amount = 0
        let absTotal = 0
        const absByColor = new Map<string, number>()
        for (const e of list) {
            amount += e.amount
            const abs = Math.abs(e.amount)
            absTotal += abs
            absByColor.set(e.colorKey, (absByColor.get(e.colorKey) || 0) + abs)
        }
        const shares: CashflowShare[] = absTotal > 0 ? orderCashflowKeys(absByColor.keys(), colorOrder).
            map((colorKey) => ({colorKey, amount: absByColor.get(colorKey) || 0, fraction: (absByColor.get(colorKey) || 0) / absTotal})).
            filter((s) => s.amount > 0) : []
        return {currencyKey, amount, count: list.length, shares}
    })
    return {totals, entries: [...entries].sort(compareEntries)}
}

export function buildCashflowMatrix(entries: readonly CashflowEntry[], options: CashflowMatrixOptions): CashflowMatrix {
    const {startMonth, rowLabel, currencyOrder = [], colorOrder = []} = options
    const monthCount = Math.max(1, Math.floor(options.monthCount))
    const endMonth = startMonth + monthCount - 1
    const months = Array.from({length: monthCount}, (_, i) => startMonth + i)
    const inRange = (e: CashflowEntry) => e.month >= startMonth && e.month <= endMonth
    const summarize = (list: readonly CashflowEntry[]) => summarizeCashflowCell(list, currencyOrder, colorOrder)

    const byRow = new Map<string, CashflowEntry[]>()
    for (const e of entries) {
        const list = byRow.get(e.rowKey)
        if (list) {
            list.push(e)
        } else {
            byRow.set(e.rowKey, [e])
        }
    }

    const rows: CashflowRow[] = []
    byRow.forEach((rowEntries, key) => {
        const visible = rowEntries.filter(inRange)
        if (visible.length === 0) {
            return
        }
        const byMonth = new Map<number, CashflowEntry[]>()
        for (const e of visible) {
            byMonth.set(e.month, [...(byMonth.get(e.month) || []), e])
        }
        const cells = new Map<number, CashflowCell>()
        byMonth.forEach((list, month) => cells.set(month, summarize(list)))
        rows.push({
            key,
            label: rowLabel(key),
            earliestMs: Math.min(...rowEntries.map((e) => e.date.ms)),
            cells,
            total: summarize(visible),
        })
    })
    rows.sort((a, b) => {
        const aNone = a.key === CASHFLOW_NONE_KEY
        const bNone = b.key === CASHFLOW_NONE_KEY
        if (aNone !== bNone) {
            return aNone ? 1 : -1
        }
        return (a.earliestMs - b.earliestMs) || a.label.localeCompare(b.label) || a.key.localeCompare(b.key)
    })

    const visibleEntries = entries.filter(inRange)
    const totalsByMonth = new Map<number, CashflowCell>()
    for (const month of months) {
        const list = visibleEntries.filter((e) => e.month === month)
        if (list.length > 0) {
            totalsByMonth.set(month, summarize(list))
        }
    }

    return {
        months,
        currencyKeys: orderCashflowKeys(visibleEntries.map((e) => e.currencyKey), currencyOrder),
        rows,
        totalsByMonth,
        grandTotal: summarize(visibleEntries),
    }
}

// ---------------------------------------------------------------------------
// Month range

export type CashflowRange = {
    startMonth: number
    monthCount: number
}

export function clampCashflowMonthCount(value: unknown): number | undefined {
    if (typeof value !== 'number' || !isFinite(value)) {
        return undefined
    }
    return Math.min(CASHFLOW_MAX_MONTH_COUNT, Math.max(1, Math.round(value)))
}

// The range on screen: the saved start month (else 2 months before today)
// and the saved month count (else 15, i.e. up to 12 months after today).
export function resolveCashflowRange(startMonthKey: unknown, monthCount: unknown, currentMonth: number): CashflowRange {
    return {
        startMonth: parseMonthKey(startMonthKey) ?? (currentMonth - CASHFLOW_DEFAULT_MONTHS_BEFORE),
        monthCount: clampCashflowMonthCount(monthCount) ?? CASHFLOW_DEFAULT_MONTH_COUNT,
    }
}

// Smallest range covering every entry. A span longer than the maximum
// keeps the latest months (plans matter more than old history).
export function fitCashflowRange(entries: readonly CashflowEntry[]): CashflowRange | undefined {
    if (entries.length === 0) {
        return undefined
    }
    let first = entries[0].month
    let last = entries[0].month
    for (const e of entries) {
        first = Math.min(first, e.month)
        last = Math.max(last, e.month)
    }
    const span = last - first + 1
    if (span > CASHFLOW_MAX_MONTH_COUNT) {
        return {startMonth: last - CASHFLOW_MAX_MONTH_COUNT + 1, monthCount: CASHFLOW_MAX_MONTH_COUNT}
    }
    return {startMonth: first, monthCount: span}
}

// ---------------------------------------------------------------------------
// Labels and formatting

export type CashflowLabelContext = {
    cardTitle: (cardId: string) => string | undefined
    userName: (userId: string) => string | undefined
    noneLabel: string
    allLabel: string
    untitledLabel: string
}

export function cashflowOptionLabel(property: IPropertyTemplate | undefined, key: string): string {
    const option = (property?.options || []).find((o) => o.id === key)
    return option ? option.value : key
}

export function cashflowRowLabel(key: string, rowProperty: IPropertyTemplate | undefined, ctx: CashflowLabelContext): string {
    if (key === CASHFLOW_ALL_KEY) {
        return ctx.allLabel
    }
    if (key === CASHFLOW_NONE_KEY) {
        return ctx.noneLabel
    }
    if (!rowProperty) {
        return key
    }
    if (rowProperty.type === 'select' || rowProperty.type === 'multiSelect') {
        return cashflowOptionLabel(rowProperty, key)
    }
    if (PERSON_TYPES.includes(rowProperty.type)) {
        return ctx.userName(key) || key
    }
    if (rowProperty.type === 'task' || rowProperty.type === 'multiTask') {
        const title = ctx.cardTitle(key)
        if (title === undefined) {
            return key
        }
        return title || ctx.untitledLabel
    }
    return key
}

// Thousands separators from the locale; no cents on amounts of 1 000 and
// more in compact mode (cells), up to 2 decimals otherwise.
export function formatCashflowAmount(value: number, locale: string, compact = true): string {
    const maximumFractionDigits = compact && Math.abs(value) >= 1000 ? 0 : 2
    const opts: Intl.NumberFormatOptions = {maximumFractionDigits, minimumFractionDigits: 0}
    try {
        return new Intl.NumberFormat(locale, opts).format(value)
    } catch {
        return new Intl.NumberFormat('en', opts).format(value)
    }
}

// ---------------------------------------------------------------------------
// Defaults

export function resolveCashflowDateProperty(properties: readonly IPropertyTemplate[], dateDisplayPropertyId?: string): IPropertyTemplate | undefined {
    const chosen = dateDisplayPropertyId ? properties.find((p) => p.id === dateDisplayPropertyId) : undefined
    if (chosen && isCashflowDatePropertyType(chosen.type)) {
        return chosen
    }
    return properties.find((p) => isCashflowDatePropertyType(p.type))
}

const CURRENCY_NAME = /curr|валют|valut|waluta|devise|moneda|währung/i
const CURRENCY_CODE = /^[A-Z]{3}$/

// A select named like "Currency", else one whose options all look like
// ISO 4217 codes (USD, RSD, ...).
export function guessCashflowCurrencyProperty(properties: readonly IPropertyTemplate[]): IPropertyTemplate | undefined {
    const selects = properties.filter((p) => isCashflowCurrencyPropertyType(p.type))
    return selects.find((p) => CURRENCY_NAME.test(p.name)) ||
        selects.find((p) => (p.options || []).length > 0 && (p.options || []).every((o) => CURRENCY_CODE.test(o.value.trim())))
}

export type CashflowViewDefaults = {
    dateDisplayPropertyId?: string
    cashflowAmountPropertyId?: string
    cashflowRowPropertyId?: string
    cashflowCurrencyPropertyId?: string
    colorPropertyId?: string
}

// Property picks for a new Cashflow view: first date/deadline, first
// number, first task link (e.g. "Contract"), a currency-looking select,
// and the first other select (usually the status) for colours.
export function defaultCashflowViewFields(properties: readonly IPropertyTemplate[]): CashflowViewDefaults {
    const currency = guessCashflowCurrencyProperty(properties)
    return {
        dateDisplayPropertyId: properties.find((p) => isCashflowDatePropertyType(p.type))?.id,
        cashflowAmountPropertyId: properties.find((p) => isCashflowAmountPropertyType(p.type))?.id,
        cashflowRowPropertyId: properties.find((p) => p.type === 'task' || p.type === 'multiTask')?.id,
        cashflowCurrencyPropertyId: currency?.id,
        colorPropertyId: properties.find((p) => isCashflowColorPropertyType(p.type) && p.id !== currency?.id)?.id,
    }
}
