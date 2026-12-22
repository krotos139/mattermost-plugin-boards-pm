// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// Pure grouping logic for Timeline milestones. With "Milestones" set to a
// task / multiTask property, a card whose property points at another card in
// the view is not drawn as its own row: it is drawn on that card's row (e.g.
// payment stages on their contract) — as a diamond when it has a single day,
// as a segment spanning its range when it has a multi-day range. See
// ganttView.tsx / ganttOverlay.ts for the rendering side.

export type MilestoneSource = {
    id: string

    // Card ids stored in the card's milestone (task / multiTask) property.
    parentIds: readonly string[]

    // True when the card has its own start date for the Display-by property.
    hasOwnDate: boolean

    // The card's date value (ms): `from` and, for a range, `to`. Undefined
    // when the card has no date.
    start?: number
    end?: number
}

export type MilestoneMarker = {
    cardId: string
    parentId: string

    // 'segment' for a range covering more than one day, else 'diamond'.
    kind: 'diamond' | 'segment'

    // Local midnight of the first and last day (equal for a diamond).
    start: number
    end: number
}

const startOfDay = (ms: number): number => {
    const d = new Date(ms)
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

// Diamond or segment for a dated card, compared by calendar day; a reversed
// range is read as its two ends. Undefined when the card has no date.
export function classifyMilestone(start?: number, end?: number): Pick<MilestoneMarker, 'kind' | 'start' | 'end'> | undefined {
    if (start === undefined) {
        return undefined
    }
    const a = startOfDay(start)
    const b = end === undefined ? a : startOfDay(end)
    if (a === b) {
        return {kind: 'diamond', start: a, end: a}
    }
    return {kind: 'segment', start: Math.min(a, b), end: Math.max(a, b)}
}

export type MilestoneLayout = {

    // Cards drawn as markers on another row instead of as their own row.
    hiddenIds: Set<string>

    // Markers per row card id, ordered by start date (then end, card id).
    markersByParent: Map<string, MilestoneMarker[]>

    // Every card drawn on a row, dated or not (for the panel's aggregates).
    membersByParent: Map<string, string[]>

    // Rows without their own date get a span covering their markers
    // (segment ranges included) so they still render.
    derivedSpans: Map<string, {start: number, end: number}>
}

// `sources` must contain every card in the (filtered) view, dated or not:
// only parents present in it count.
//
// Rules:
// - A card with no present parent is a row.
// - Any other card hangs off the rows reached by walking up through present
//   parents, so a milestone of a milestone ends up on the top-level row and
//   a multiTask value with several present parents yields one marker each.
// - A card whose walk never reaches a row (a pure cycle) keeps its own row.
// - Hidden cards without a date produce no marker; see classifyMilestone
//   for diamond vs segment.
export function buildMilestoneLayout(sources: readonly MilestoneSource[]): MilestoneLayout {
    const byId = new Map<string, MilestoneSource>()
    for (const s of sources) {
        byId.set(s.id, s)
    }

    const presentParents = new Map<string, string[]>()
    for (const s of sources) {
        const parents = Array.from(new Set(s.parentIds)).filter((p) => p !== s.id && byId.has(p))
        if (parents.length > 0) {
            presentParents.set(s.id, parents)
        }
    }

    const hiddenIds = new Set<string>()
    const markersByParent = new Map<string, MilestoneMarker[]>()
    const membersByParent = new Map<string, string[]>()
    presentParents.forEach((parents, id) => {
        const rows: string[] = []
        const seen = new Set<string>([id])
        const queue = [...parents]
        while (queue.length > 0) {
            const cur = queue.shift() as string
            if (seen.has(cur)) {
                continue
            }
            seen.add(cur)
            const up = presentParents.get(cur)
            if (up) {
                queue.push(...up)
            } else {
                rows.push(cur)
            }
        }
        if (rows.length === 0) {
            return
        }
        hiddenIds.add(id)
        for (const parentId of rows) {
            const members = membersByParent.get(parentId) || []
            members.push(id)
            membersByParent.set(parentId, members)
        }
        const source = byId.get(id)
        const shape = classifyMilestone(source?.start, source?.end)
        if (!shape) {
            return
        }
        for (const parentId of rows) {
            const list = markersByParent.get(parentId) || []
            list.push({cardId: id, parentId, ...shape})
            markersByParent.set(parentId, list)
        }
    })

    const derivedSpans = new Map<string, {start: number, end: number}>()
    markersByParent.forEach((list, parentId) => {
        list.sort((a, b) => (a.start - b.start) || (a.end - b.end) || (a.cardId < b.cardId ? -1 : a.cardId > b.cardId ? 1 : 0))
        if (!byId.get(parentId)?.hasOwnDate) {
            derivedSpans.set(parentId, {
                start: list[0].start,
                end: list.reduce((max, m) => Math.max(max, m.end), list[0].end),
            })
        }
    })

    return {hiddenIds, markersByParent, membersByParent, derivedSpans}
}
