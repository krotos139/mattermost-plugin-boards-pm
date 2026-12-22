// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {aggregateMilestoneValues, isEmptyPropertyValue, nextGanttSort} from './ganttPanel'

const date = (from: number, to?: number) => JSON.stringify(to === undefined ? {from} : {from, to})

describe('components/gantt/ganttPanel', () => {
    describe('nextGanttSort', () => {
        test('first click on a column sorts ascending', () => {
            expect(nextGanttSort(undefined, 'p1')).toEqual({propertyId: 'p1', reversed: false})
            expect(nextGanttSort({propertyId: 'p2', reversed: true}, 'p1')).toEqual({propertyId: 'p1', reversed: false})
        })

        test('clicking the sorted column toggles the direction', () => {
            expect(nextGanttSort({propertyId: 'p1', reversed: false}, 'p1')).toEqual({propertyId: 'p1', reversed: true})
            expect(nextGanttSort({propertyId: 'p1', reversed: true}, 'p1')).toEqual({propertyId: 'p1', reversed: false})
        })
    })

    describe('aggregateMilestoneValues', () => {
        test('numbers are summed, empty and invalid values skipped', () => {
            expect(aggregateMilestoneValues('number', ['1000', '', undefined, 'abc', ' 250.5 ', ['20']])).toEqual({kind: 'sum', value: 1270.5, count: 3})
            expect(aggregateMilestoneValues('number', ['-100', '100'])).toEqual({kind: 'sum', value: 0, count: 2})
        })

        test('no numeric value → no aggregate', () => {
            expect(aggregateMilestoneValues('number', ['', undefined])).toBeNull()
            expect(aggregateMilestoneValues('number', [])).toBeNull()
        })

        test('dates give the earliest start to the latest end', () => {
            expect(aggregateMilestoneValues('date', [date(300, 400), date(100), '', 'not json', date(250, 900)])).toEqual({kind: 'dateRange', start: 100, end: 900, count: 3})
            expect(aggregateMilestoneValues('deadline', [date(50)])).toEqual({kind: 'dateRange', start: 50, end: 50, count: 1})
            expect(aggregateMilestoneValues('date', ['', undefined])).toBeNull()
        })

        test('selects and other types have no aggregate', () => {
            expect(aggregateMilestoneValues('select', ['opt1', 'opt2'])).toBeNull()
            expect(aggregateMilestoneValues('text', ['a'])).toBeNull()
        })
    })

    test('isEmptyPropertyValue', () => {
        expect(isEmptyPropertyValue(undefined)).toBe(true)
        expect(isEmptyPropertyValue('')).toBe(true)
        expect(isEmptyPropertyValue([])).toBe(true)
        expect(isEmptyPropertyValue('0')).toBe(false)
        expect(isEmptyPropertyValue(['x'])).toBe(false)
    })
})
