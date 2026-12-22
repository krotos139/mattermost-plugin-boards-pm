// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {IPropertyTemplate} from '../../blocks/board'
import {Card, createCard} from '../../blocks/card'

import {
    CASHFLOW_ALL_KEY,
    CASHFLOW_DEFAULT_MONTH_COUNT,
    CASHFLOW_MAX_MONTH_COUNT,
    CASHFLOW_NONE_KEY,
    CashflowEntry,
    CashflowLabelContext,
    buildCashflowEntries,
    buildCashflowMatrix,
    cashflowRowLabel,
    clampCashflowMonthCount,
    defaultCashflowViewFields,
    firstPropertyValue,
    fitCashflowRange,
    formatCashflowAmount,
    formatMonthKey,
    guessCashflowCurrencyProperty,
    monthIndex,
    monthIndexOfCashflowDate,
    monthOfIndex,
    orderCashflowKeys,
    parseCashflowAmount,
    parseMonthKey,
    readCashflowDate,
    resolveCashflowDateProperty,
    resolveCashflowRange,
    summarizeCashflowCell,
} from './cashflowModel'

// Date-only values are stored as 12:00 UTC of the picked day.
const day = (y: number, m: number, d: number): number => Date.UTC(y, m - 1, d, 12)
const dateValue = (from: number, to?: number): string => JSON.stringify(to === undefined ? {from} : {from, to})

const prop = (id: string, type: IPropertyTemplate['type'], options: Array<[string, string, string?]> = [], name = id): IPropertyTemplate => ({
    id,
    name,
    type,
    options: options.map(([oid, value, color]) => ({id: oid, value, color: color || 'propColorDefault'})),
})

const dateProp = prop('date', 'date')
const amountProp = prop('amount', 'number')
const contractProp = prop('contract', 'task')
const currencyProp = prop('currency', 'select', [['usd', 'USD'], ['rsd', 'RSD']], 'Currency')
const statusProp = prop('status', 'select', [['plan', 'Plan', 'propColorGray'], ['inv', 'Invoiced', 'propColorBlue'], ['paid', 'Paid', 'propColorGreen']], 'Status')

let seq = 0
const card = (title: string, properties: Record<string, string | string[]>): Card => {
    const c = createCard()
    c.id = `card${++seq}`
    c.title = title
    c.fields.properties = properties
    return c
}

const entry = (partial: Partial<CashflowEntry> & {month: number, amount: number}): CashflowEntry => ({
    cardId: partial.cardId || `e${++seq}`,
    title: partial.title || '',
    date: partial.date || {ms: 0, includeTime: false},
    rowKey: partial.rowKey || CASHFLOW_ALL_KEY,
    currencyKey: partial.currencyKey || CASHFLOW_ALL_KEY,
    colorKey: partial.colorKey || CASHFLOW_NONE_KEY,
    ...partial,
})

describe('components/cashflow/cashflowModel', () => {
    describe('months', () => {
        test('index round-trips through YYYY-MM', () => {
            const idx = monthIndex(2026, 11)
            expect(monthOfIndex(idx)).toEqual({year: 2026, month: 11})
            expect(formatMonthKey(idx)).toBe('2026-12')
            expect(parseMonthKey('2026-12')).toBe(idx)
            expect(monthOfIndex(idx + 1)).toEqual({year: 2027, month: 0})
        })

        test('parseMonthKey rejects garbage', () => {
            expect(parseMonthKey('2026-13')).toBeUndefined()
            expect(parseMonthKey('2026-00')).toBeUndefined()
            expect(parseMonthKey('2026-1')).toBeUndefined()
            expect(parseMonthKey(undefined)).toBeUndefined()
            expect(parseMonthKey(202612)).toBeUndefined()
        })
    })

    describe('readCashflowDate', () => {
        test('uses the range end when present, else the start', () => {
            expect(readCashflowDate(dateValue(day(2026, 1, 10)))?.ms).toBe(day(2026, 1, 10))
            expect(readCashflowDate(dateValue(day(2026, 1, 10), day(2026, 3, 5)))?.ms).toBe(day(2026, 3, 5))
        })

        test('accepts a legacy plain timestamp', () => {
            expect(readCashflowDate(String(day(2026, 5, 1)))?.ms).toBe(day(2026, 5, 1))
        })

        test('rejects empty and malformed values', () => {
            expect(readCashflowDate('')).toBeUndefined()
            expect(readCashflowDate(undefined)).toBeUndefined()
            expect(readCashflowDate('{oops')).toBeUndefined()
            expect(readCashflowDate('{}')).toBeUndefined()
            expect(readCashflowDate(['x'])).toBeUndefined()
        })

        test('date-only values bucket by their UTC month', () => {
            // 12:00 UTC on the 1st and the 31st stay in their month in any time zone.
            expect(monthIndexOfCashflowDate(readCashflowDate(dateValue(day(2026, 12, 31)))!)).toBe(monthIndex(2026, 11))
            expect(monthIndexOfCashflowDate(readCashflowDate(dateValue(day(2027, 1, 1)))!)).toBe(monthIndex(2027, 0))
        })

        test('values with time bucket by local month', () => {
            const local = new Date(2027, 0, 1, 0, 30).getTime()
            const d = readCashflowDate(JSON.stringify({from: local, includeTime: true}))!
            expect(d.includeTime).toBe(true)
            expect(monthIndexOfCashflowDate(d)).toBe(monthIndex(2027, 0))
        })
    })

    describe('parseCashflowAmount', () => {
        test.each([
            ['1500', 1500],
            ['-250.5', -250.5],
            ['64 460', 64460],
            ['64 460', 64460],
            ['1,234,567.89', 1234567.89],
            ['1500,50', 1500.5],
            ["1'000", 1000],
            ['12 USD', 12],
            ['0', 0],
        ])('%s → %d', (raw, expected) => {
            expect(parseCashflowAmount(raw)).toBe(expected)
        })

        test('rejects empty and non-numeric values', () => {
            expect(parseCashflowAmount('')).toBeUndefined()
            expect(parseCashflowAmount('  ')).toBeUndefined()
            expect(parseCashflowAmount('abc')).toBeUndefined()
            expect(parseCashflowAmount(undefined)).toBeUndefined()
        })
    })

    test('firstPropertyValue takes the first non-empty array entry', () => {
        expect(firstPropertyValue('a')).toBe('a')
        expect(firstPropertyValue(['', 'b', 'c'])).toBe('b')
        expect(firstPropertyValue([])).toBe('')
        expect(firstPropertyValue(undefined)).toBe('')
    })

    describe('buildCashflowEntries', () => {
        test('skips cards without date or amount and reads every key', () => {
            const cards = [
                card('Stage 1', {date: dateValue(day(2026, 11, 5)), amount: '1000', contract: 'c1', currency: 'usd', status: 'paid'}),
                card('No amount', {date: dateValue(day(2026, 11, 5))}),
                card('No date', {amount: '5'}),
                card('Bad amount', {date: dateValue(day(2026, 11, 5)), amount: 'n/a'}),
                card('Bare', {date: dateValue(day(2026, 12, 1)), amount: '7'}),
            ]
            const {entries, skippedCount} = buildCashflowEntries(cards, {
                dateProperty: dateProp,
                amountProperty: amountProp,
                rowProperty: contractProp,
                currencyProperty: currencyProp,
                colorProperty: statusProp,
            })
            expect(skippedCount).toBe(3)
            expect(entries).toHaveLength(2)
            expect(entries[0]).toMatchObject({title: 'Stage 1', month: monthIndex(2026, 10), amount: 1000, rowKey: 'c1', currencyKey: 'usd', colorKey: 'paid'})
            expect(entries[1]).toMatchObject({title: 'Bare', rowKey: CASHFLOW_NONE_KEY, currencyKey: CASHFLOW_NONE_KEY, colorKey: CASHFLOW_NONE_KEY})
        })

        test('without row / currency properties every card shares one bucket', () => {
            const {entries} = buildCashflowEntries([card('A', {date: dateValue(day(2026, 1, 1)), amount: '1'})], {dateProperty: dateProp, amountProperty: amountProp})
            expect(entries[0].rowKey).toBe(CASHFLOW_ALL_KEY)
            expect(entries[0].currencyKey).toBe(CASHFLOW_ALL_KEY)
        })

        test('multi-value row properties use the first value only', () => {
            const tags = prop('tags', 'multiSelect', [['a', 'A'], ['b', 'B']])
            const {entries} = buildCashflowEntries([card('X', {date: dateValue(day(2026, 1, 1)), amount: '10', tags: ['b', 'a']})], {
                dateProperty: dateProp, amountProperty: amountProp, rowProperty: tags,
            })
            expect(entries).toHaveLength(1)
            expect(entries[0].rowKey).toBe('b')
        })

        test('a date range is bucketed by its end', () => {
            const {entries} = buildCashflowEntries([card('R', {date: dateValue(day(2026, 1, 20), day(2026, 2, 3)), amount: '10'})], {
                dateProperty: dateProp, amountProperty: amountProp,
            })
            expect(entries[0].month).toBe(monthIndex(2026, 1))
        })

        test('unconfigured date or amount yields nothing', () => {
            const cards = [card('A', {date: dateValue(day(2026, 1, 1)), amount: '1'})]
            expect(buildCashflowEntries(cards, {dateProperty: dateProp}).entries).toHaveLength(0)
            expect(buildCashflowEntries(cards, {amountProperty: amountProp}).entries).toHaveLength(0)
        })
    })

    describe('summarizeCashflowCell', () => {
        test('keeps currencies apart, in option order, and computes colour shares', () => {
            const cell = summarizeCashflowCell([
                entry({month: 0, amount: 100, currencyKey: 'rsd', colorKey: 'paid'}),
                entry({month: 0, amount: 300, currencyKey: 'usd', colorKey: 'paid'}),
                entry({month: 0, amount: 100, currencyKey: 'usd', colorKey: 'plan'}),
            ], ['usd', 'rsd'], ['plan', 'inv', 'paid'])
            expect(cell.totals.map((t) => [t.currencyKey, t.amount, t.count])).toEqual([['usd', 400, 2], ['rsd', 100, 1]])
            expect(cell.totals[0].shares).toEqual([
                {colorKey: 'plan', amount: 100, fraction: 0.25},
                {colorKey: 'paid', amount: 300, fraction: 0.75},
            ])
        })

        test('shares use absolute amounts so refunds still show', () => {
            const cell = summarizeCashflowCell([
                entry({month: 0, amount: 300, colorKey: 'paid'}),
                entry({month: 0, amount: -100, colorKey: CASHFLOW_NONE_KEY}),
            ])
            expect(cell.totals[0].amount).toBe(200)
            expect(cell.totals[0].shares.map((s) => [s.colorKey, s.fraction])).toEqual([['paid', 0.75], [CASHFLOW_NONE_KEY, 0.25]])
        })

        test('all-zero cells have no shares', () => {
            const cell = summarizeCashflowCell([entry({month: 0, amount: 0})])
            expect(cell.totals[0].amount).toBe(0)
            expect(cell.totals[0].shares).toEqual([])
        })

        test('entries are sorted by date then title', () => {
            const cell = summarizeCashflowCell([
                entry({month: 0, amount: 1, title: 'b', date: {ms: 2, includeTime: false}}),
                entry({month: 0, amount: 1, title: 'a', date: {ms: 2, includeTime: false}}),
                entry({month: 0, amount: 1, title: 'z', date: {ms: 1, includeTime: false}}),
            ])
            expect(cell.entries.map((e) => e.title)).toEqual(['z', 'a', 'b'])
        })
    })

    test('orderCashflowKeys: known order, then unknown alphabetically, then none', () => {
        expect(orderCashflowKeys([CASHFLOW_NONE_KEY, 'zz', 'rsd', 'aa', 'usd'], ['usd', 'rsd', 'eur'])).toEqual(['usd', 'rsd', 'aa', 'zz', CASHFLOW_NONE_KEY])
    })

    describe('buildCashflowMatrix', () => {
        const jan = monthIndex(2027, 0)
        const entries = [
            entry({cardId: 'a1', rowKey: 'tis', month: jan, amount: 64460, currencyKey: 'usd', date: {ms: day(2027, 1, 5), includeTime: false}}),
            entry({cardId: 'a2', rowKey: 'tis', month: jan + 1, amount: 64000, currencyKey: 'usd', date: {ms: day(2027, 2, 5), includeTime: false}}),
            entry({cardId: 'b1', rowKey: 'woh', month: jan, amount: 5000, currencyKey: 'usd', date: {ms: day(2026, 12, 20), includeTime: false}}),
            entry({cardId: 'b0', rowKey: 'woh', month: jan - 6, amount: 1, currencyKey: 'usd', date: {ms: day(2026, 7, 1), includeTime: false}}),
            entry({cardId: 'c1', rowKey: 'kf', month: jan + 1, amount: 95297, currencyKey: 'rsd', date: {ms: day(2027, 2, 1), includeTime: false}}),
            entry({cardId: 'n1', rowKey: CASHFLOW_NONE_KEY, month: jan, amount: 10, currencyKey: 'usd', date: {ms: day(2020, 1, 1), includeTime: false}}),
            entry({cardId: 'old', rowKey: 'gone', month: jan - 24, amount: 99, currencyKey: 'usd', date: {ms: day(2025, 1, 1), includeTime: false}}),
        ]
        const labels: Record<string, string> = {tis: 'TIS', woh: 'WoH', kf: 'KF', [CASHFLOW_NONE_KEY]: 'No contract', gone: 'Gone'}
        const matrix = buildCashflowMatrix(entries, {
            startMonth: jan,
            monthCount: 3,
            rowLabel: (k) => labels[k] || k,
            currencyOrder: ['usd', 'rsd'],
        })

        test('months cover the requested range', () => {
            expect(matrix.months).toEqual([jan, jan + 1, jan + 2])
        })

        test('rows without data in range are dropped; order is earliest date, none last', () => {
            // WoH's earliest card (Jul 2026) is outside the range but still decides its order.
            expect(matrix.rows.map((r) => r.label)).toEqual(['WoH', 'TIS', 'KF', 'No contract'])
        })

        test('cells sum per currency and row totals cover the visible range only', () => {
            const woh = matrix.rows.find((r) => r.key === 'woh')!
            expect(woh.cells.get(jan)?.totals).toEqual([expect.objectContaining({currencyKey: 'usd', amount: 5000})])
            expect(woh.cells.has(jan + 1)).toBe(false)
            expect(woh.total.totals[0].amount).toBe(5000)
            const tis = matrix.rows.find((r) => r.key === 'tis')!
            expect(tis.total.totals[0].amount).toBe(128460)
        })

        test('totals row is per currency, never summed across currencies', () => {
            expect(matrix.currencyKeys).toEqual(['usd', 'rsd'])
            expect(matrix.totalsByMonth.get(jan)?.totals.map((t) => [t.currencyKey, t.amount])).toEqual([['usd', 69470]])
            expect(matrix.totalsByMonth.get(jan + 1)?.totals.map((t) => [t.currencyKey, t.amount])).toEqual([['usd', 64000], ['rsd', 95297]])
            expect(matrix.totalsByMonth.has(jan + 2)).toBe(false)
            expect(matrix.grandTotal.totals.map((t) => [t.currencyKey, t.amount])).toEqual([['usd', 133470], ['rsd', 95297]])
            expect(matrix.grandTotal.entries).toHaveLength(5)
        })
    })

    describe('range', () => {
        const dec2026 = monthIndex(2026, 11)

        test('default is 2 months before today to 12 months after', () => {
            const r = resolveCashflowRange(undefined, undefined, dec2026)
            expect(r.startMonth).toBe(monthIndex(2026, 9))
            expect(r.monthCount).toBe(CASHFLOW_DEFAULT_MONTH_COUNT)
            expect(r.startMonth + r.monthCount - 1).toBe(monthIndex(2027, 11))
        })

        test('saved values win; bad ones fall back', () => {
            expect(resolveCashflowRange('2025-03', 6, dec2026)).toEqual({startMonth: monthIndex(2025, 2), monthCount: 6})
            expect(resolveCashflowRange('nope', 'x', dec2026)).toEqual({startMonth: monthIndex(2026, 9), monthCount: CASHFLOW_DEFAULT_MONTH_COUNT})
            expect(clampCashflowMonthCount(0)).toBe(1)
            expect(clampCashflowMonthCount(1000)).toBe(CASHFLOW_MAX_MONTH_COUNT)
        })

        test('fit covers all entries', () => {
            expect(fitCashflowRange([])).toBeUndefined()
            expect(fitCashflowRange([entry({month: 10, amount: 1}), entry({month: 4, amount: 1}), entry({month: 7, amount: 1})])).toEqual({startMonth: 4, monthCount: 7})
        })

        test('fit keeps the latest months when the span is too long', () => {
            const r = fitCashflowRange([entry({month: 0, amount: 1}), entry({month: 100, amount: 1})])
            expect(r).toEqual({startMonth: 100 - CASHFLOW_MAX_MONTH_COUNT + 1, monthCount: CASHFLOW_MAX_MONTH_COUNT})
        })
    })

    describe('labels', () => {
        const ctx: CashflowLabelContext = {
            cardTitle: (id) => ({c1: 'TIS contract', c2: ''} as Record<string, string>)[id],
            userName: (id) => (id === 'u1' ? 'alice' : undefined),
            noneLabel: 'None',
            allLabel: 'All',
            untitledLabel: 'Untitled',
        }

        test('task rows show the linked card title, unknown ids show the id', () => {
            expect(cashflowRowLabel('c1', contractProp, ctx)).toBe('TIS contract')
            expect(cashflowRowLabel('c2', contractProp, ctx)).toBe('Untitled')
            expect(cashflowRowLabel('zzz', contractProp, ctx)).toBe('zzz')
        })

        test('select, person and synthetic rows', () => {
            expect(cashflowRowLabel('paid', statusProp, ctx)).toBe('Paid')
            expect(cashflowRowLabel('u1', prop('owner', 'person'), ctx)).toBe('alice')
            expect(cashflowRowLabel('u2', prop('owner', 'multiPerson'), ctx)).toBe('u2')
            expect(cashflowRowLabel(CASHFLOW_NONE_KEY, contractProp, ctx)).toBe('None')
            expect(cashflowRowLabel(CASHFLOW_ALL_KEY, undefined, ctx)).toBe('All')
        })

        test('amount formatting uses locale separators', () => {
            expect(formatCashflowAmount(64460, 'en')).toBe('64,460')
            expect(formatCashflowAmount(64460.4, 'en')).toBe('64,460')
            expect(formatCashflowAmount(64460.4, 'en', false)).toBe('64,460.4')
            expect(formatCashflowAmount(15.43, 'en')).toBe('15.43')
            expect(formatCashflowAmount(-1200, 'en')).toBe('-1,200')
            expect(formatCashflowAmount(1000, 'de')).toBe('1.000')
        })
    })

    describe('defaults', () => {
        const props = [
            prop('title2', 'text'),
            prop('status', 'select', [['p', 'Plan']], 'Status'),
            prop('cur', 'select', [['u', 'USD'], ['r', 'RSD']], 'Валюта'),
            prop('created', 'createdTime'),
            prop('due', 'deadline'),
            prop('amt', 'number'),
            prop('contract', 'multiTask'),
        ]

        test('new view picks date, amount, task link, currency and a colour select', () => {
            expect(defaultCashflowViewFields(props)).toEqual({
                dateDisplayPropertyId: 'due',
                cashflowAmountPropertyId: 'amt',
                cashflowRowPropertyId: 'contract',
                cashflowCurrencyPropertyId: 'cur',
                colorPropertyId: 'status',
            })
        })

        test('currency is guessed from ISO-looking options when the name does not say', () => {
            const ps = [prop('s', 'select', [['a', 'Open']]), prop('m', 'select', [['u', 'USD'], ['e', 'EUR']], 'Money')]
            expect(guessCashflowCurrencyProperty(ps)?.id).toBe('m')
            expect(guessCashflowCurrencyProperty([prop('s', 'select', [['a', 'Open']])])).toBeUndefined()
        })

        test('date property falls back to the first date/deadline', () => {
            expect(resolveCashflowDateProperty(props, 'created')?.id).toBe('due')
            expect(resolveCashflowDateProperty(props, undefined)?.id).toBe('due')
            expect(resolveCashflowDateProperty([...props, dateProp], 'date')?.id).toBe('date')
            expect(resolveCashflowDateProperty([prop('x', 'text')])).toBeUndefined()
        })
    })
})
