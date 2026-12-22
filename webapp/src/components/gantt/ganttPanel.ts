// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// Pure helpers for the Timeline's left-hand property panel: header-click
// sorting and the read-only aggregates shown on a parent (contract) row for
// properties it has no value of its own for.

import {ISortOption} from '../../blocks/boardView'

// Header click: the sorted column flips direction, any other column sorts
// ascending. The Timeline keeps a single sort entry.
export function nextGanttSort(current: ISortOption | undefined, propertyId: string): ISortOption {
    if (current && current.propertyId === propertyId) {
        return {propertyId, reversed: !current.reversed}
    }
    return {propertyId, reversed: false}
}

export type PanelAggregate =
    | {kind: 'sum', value: number, count: number}
    | {kind: 'dateRange', start: number, end: number, count: number}

const firstValue = (v: unknown): unknown => (Array.isArray(v) ? v[0] : v)

function parseNumber(v: unknown): number | undefined {
    const raw = firstValue(v)
    if (raw === undefined || raw === null || raw === '') {
        return undefined
    }
    const n = typeof raw === 'number' ? raw : Number(String(raw).trim())
    return isFinite(n) ? n : undefined
}

function parseDateRange(v: unknown): {from: number, to: number} | undefined {
    const raw = firstValue(v)
    if (typeof raw !== 'string' || raw === '') {
        return undefined
    }
    try {
        const obj = JSON.parse(raw)
        if (typeof obj?.from !== 'number') {
            return undefined
        }
        return {from: obj.from, to: typeof obj.to === 'number' ? obj.to : obj.from}
    } catch {
        return undefined
    }
}

// Aggregate of the milestone cards' raw values for one property:
// number → sum, date / deadline → earliest start .. latest end. Other types
// (selects included) and properties no milestone has a value for → null.
export function aggregateMilestoneValues(propertyType: string, values: readonly unknown[]): PanelAggregate | null {
    if (propertyType === 'number') {
        let sum = 0
        let count = 0
        for (const v of values) {
            const n = parseNumber(v)
            if (n !== undefined) {
                sum += n
                count++
            }
        }
        return count > 0 ? {kind: 'sum', value: sum, count} : null
    }
    if (propertyType === 'date' || propertyType === 'deadline') {
        let start = Infinity
        let end = -Infinity
        let count = 0
        for (const v of values) {
            const r = parseDateRange(v)
            if (r) {
                start = Math.min(start, r.from, r.to)
                end = Math.max(end, r.from, r.to)
                count++
            }
        }
        return count > 0 ? {kind: 'dateRange', start, end, count} : null
    }
    return null
}

// True when a card has no value of its own for a property (the panel then
// shows the milestones' aggregate instead).
export function isEmptyPropertyValue(v: unknown): boolean {
    return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)
}
