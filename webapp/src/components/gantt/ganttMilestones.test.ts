// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {buildMilestoneLayout, classifyMilestone, MilestoneSource} from './ganttMilestones'

const D = (day: number, month = 0, year = 2026): number => new Date(year, month, day).getTime()

const card = (id: string, opts: Partial<MilestoneSource> = {}): MilestoneSource => ({
    id,
    parentIds: [],
    hasOwnDate: true,
    start: D(1),
    ...opts,
})

const diamond = (cardId: string, parentId: string, day: number) => ({cardId, parentId, kind: 'diamond', start: D(day), end: D(day)})

describe('components/gantt/ganttMilestones', () => {
    describe('classifyMilestone', () => {
        test('no date → nothing', () => {
            expect(classifyMilestone(undefined, undefined)).toBeUndefined()
        })

        test('single date or same-day range → diamond', () => {
            expect(classifyMilestone(D(5))).toEqual({kind: 'diamond', start: D(5), end: D(5)})
            expect(classifyMilestone(D(5), D(5))).toEqual({kind: 'diamond', start: D(5), end: D(5)})

            // Different times on the same day still count as one day.
            expect(classifyMilestone(D(5) + (3 * 3600000), D(5) + (20 * 3600000))).toEqual({kind: 'diamond', start: D(5), end: D(5)})
        })

        test('multi-day range → segment normalised to days', () => {
            expect(classifyMilestone(D(1, 10, 2023) + 3600000, D(30, 10, 2023))).toEqual({kind: 'segment', start: D(1, 10, 2023), end: D(30, 10, 2023)})
            expect(classifyMilestone(D(9), D(3))).toEqual({kind: 'segment', start: D(3), end: D(9)})
        })
    })

    test('cards without a present parent stay rows', () => {
        const layout = buildMilestoneLayout([card('a'), card('b', {parentIds: ['missing']})])
        expect(layout.hiddenIds.size).toBe(0)
        expect(layout.markersByParent.size).toBe(0)
        expect(layout.derivedSpans.size).toBe(0)
    })

    test('child of a present parent becomes a marker on its row, ordered by date', () => {
        const layout = buildMilestoneLayout([
            card('contract'),
            card('stage2', {parentIds: ['contract'], start: D(20)}),
            card('stage1', {parentIds: ['contract'], start: D(10)}),
        ])
        expect(Array.from(layout.hiddenIds).sort()).toEqual(['stage1', 'stage2'])
        expect(layout.markersByParent.get('contract')).toEqual([
            diamond('stage1', 'contract', 10),
            diamond('stage2', 'contract', 20),
        ])
        expect(layout.derivedSpans.size).toBe(0)
    })

    test('point and range stages mix diamonds and segments in start order', () => {
        const layout = buildMilestoneLayout([
            card('contract', {start: D(1), end: D(28, 2)}),
            card('stage3', {parentIds: ['contract'], start: D(15, 1), end: D(28, 2)}),
            card('stage1', {parentIds: ['contract'], start: D(1)}),
            card('stage2', {parentIds: ['contract'], start: D(1), end: D(14, 1)}),
        ])
        expect(layout.markersByParent.get('contract')).toEqual([
            diamond('stage1', 'contract', 1),
            {cardId: 'stage2', parentId: 'contract', kind: 'segment', start: D(1), end: D(14, 1)},
            {cardId: 'stage3', parentId: 'contract', kind: 'segment', start: D(15, 1), end: D(28, 2)},
        ])
    })

    test('multiTask child is drawn on every present parent', () => {
        const layout = buildMilestoneLayout([
            card('p1'),
            card('p2'),
            card('child', {parentIds: ['p1', 'gone', 'p2', 'p1'], start: D(5)}),
        ])
        expect(layout.hiddenIds.has('child')).toBe(true)
        expect(layout.markersByParent.get('p1')).toEqual([diamond('child', 'p1', 5)])
        expect(layout.markersByParent.get('p2')).toEqual([diamond('child', 'p2', 5)])
        expect(layout.membersByParent.get('p1')).toEqual(['child'])
        expect(layout.membersByParent.get('p2')).toEqual(['child'])
    })

    test('parent without own date gets a span over its markers', () => {
        const layout = buildMilestoneLayout([
            card('contract', {hasOwnDate: false, start: undefined}),
            card('s1', {parentIds: ['contract'], start: D(15)}),
            card('s2', {parentIds: ['contract'], start: D(3)}),
            card('s3', {parentIds: ['contract'], start: D(9)}),
        ])
        expect(layout.derivedSpans.get('contract')).toEqual({start: D(3), end: D(15)})
    })

    test('derived span covers segment ranges, not just their starts', () => {
        const months = Array.from({length: 4}, (_, i) => card(`inv${i}`, {
            parentIds: ['tis'],
            start: D(1, 10 + i, 2023),
            end: new Date(2023, 11 + i, 0).getTime(), // last day of the month
        }))
        const layout = buildMilestoneLayout([
            card('tis', {hasOwnDate: false, start: undefined}),
            card('late', {parentIds: ['tis'], start: D(20, 0, 2024)}),
            ...months,
        ])
        const list = layout.markersByParent.get('tis') || []
        expect(list.map((m) => `${m.cardId}:${m.kind}`)).toEqual(['inv0:segment', 'inv1:segment', 'inv2:segment', 'late:diamond', 'inv3:segment'])
        expect(layout.derivedSpans.get('tis')).toEqual({start: D(1, 10, 2023), end: D(29, 1, 2024)})
    })

    test('undated child is hidden but produces no marker', () => {
        const layout = buildMilestoneLayout([
            card('contract', {hasOwnDate: false, start: undefined}),
            card('s1', {parentIds: ['contract'], hasOwnDate: false, start: undefined}),
        ])
        expect(layout.hiddenIds.has('s1')).toBe(true)
        expect(layout.markersByParent.size).toBe(0)
        expect(layout.membersByParent.get('contract')).toEqual(['s1'])
        expect(layout.derivedSpans.size).toBe(0)
    })

    test('nested milestones land on the top-level row', () => {
        const layout = buildMilestoneLayout([
            card('root'),
            card('mid', {parentIds: ['root'], start: D(4)}),
            card('leaf', {parentIds: ['mid'], start: D(8)}),
        ])
        expect(Array.from(layout.hiddenIds).sort()).toEqual(['leaf', 'mid'])
        expect(layout.markersByParent.get('root')?.map((m) => m.cardId)).toEqual(['mid', 'leaf'])
        expect(layout.markersByParent.has('mid')).toBe(false)
    })

    test('cycles and self references fall back to normal rows', () => {
        const layout = buildMilestoneLayout([
            card('a', {parentIds: ['b']}),
            card('b', {parentIds: ['a']}),
            card('self', {parentIds: ['self']}),
        ])
        expect(layout.hiddenIds.size).toBe(0)
        expect(layout.markersByParent.size).toBe(0)
    })
})
